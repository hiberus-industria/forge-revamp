package opencode

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/semver"
)

// runTimeout es lo que puede tardar cualquier orden del binario.
const runTimeout = 20 * time.Second

// callTimeout es lo que puede tardar en contestar una pregunta. Los tests lo acortan.
var callTimeout = 10 * time.Second

// Run ejecuta opencode con esos argumentos y da su salida, también si falla. env se añade
// al entorno. nil = no está instalado.
type Run func(ctx context.Context, env []string, args ...string) ([]byte, error)

// Installed es Exec, o nil si no se encuentra el binario.
func Installed() Run {
	if _, ok := Find(); !ok {
		return nil
	}
	return Exec
}

// Exec ejecuta el binario que da Find. Su salida de errores no pasa a los de Forge: puede
// llevar texto, y con una configuración rota la copia entera, con claves de la persona.
func Exec(ctx context.Context, env []string, args ...string) ([]byte, error) {
	bin, ok := Find()
	if !ok {
		return nil, ErrNoBinary
	}
	ctx, cancel := context.WithTimeout(ctx, runTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Env = append(os.Environ(), env...)
	cmd.WaitDelay = time.Second
	hide(cmd)
	out, err := cmd.Output()
	if ctx.Err() != nil {
		err = ctx.Err()
	}
	if err != nil {
		return out, fmt.Errorf("run opencode: %w", err)
	}
	return out, nil
}

// sessionID es la forma de sus ids. El que llega en una señal puede haberlo escrito
// cualquier proceso del equipo, y va a la línea de órdenes: en Windows, la de un
// opencode.cmd la lee cmd.exe.
var sessionID = regexp.MustCompile(`^ses_[A-Za-z0-9]+$`)

var (
	// ErrNoBinary dice que no se encuentra el binario de opencode.
	ErrNoBinary = errors.New("opencode binary not found")
	// ErrNoSession dice que su servicio no conoce esa sesión.
	ErrNoSession = errors.New("opencode session not found")
)

// Service habla con el servicio de opencode a través de su propio binario, que es quien
// sabe dónde escucha y con qué contraseña.
//
// Las preguntas van siempre a la dirección que da Running (`--server`). Sin ella,
// `opencode api` arranca el servicio si está parado y lo reinicia si no contesta, y Forge
// no arranca ni corta nada de la persona.
type Service struct{ Run Run }

// Conn es por dónde se pregunta al servicio en marcha.
type Conn struct{ url, password string }

// String no enseña la contraseña.
func (c Conn) String() string { return c.url }

// Session es lo que Forge lee de una sesión. La respuesta trae también su título, que
// puede ser texto de la persona: solo se decodifica lo que hay aquí (D4).
type Session struct {
	Parent, Directory string
	Created           time.Time
	// Busy e Idle son la última vez que empezó y que acabó de responder.
	Busy, Idle time.Time
	// Provider, Model y Variant son los elegidos ahora en la sesión. Vacíos, no se eligió
	// ninguno.
	Provider, Model, Variant string
	// Tokens y Cost son el total de la sesión. Input va sin la caché y Output, sin el
	// razonamiento.
	Tokens Tokens
	Cost   float64
}

// Tokens son los de una sesión, en las unidades de opencode.
type Tokens struct {
	Input     int `json:"input"`
	Output    int `json:"output"`
	Reasoning int `json:"reasoning"`
	Cache     struct {
		Read  int `json:"read"`
		Write int `json:"write"`
	} `json:"cache"`
}

// Running dice si el servicio está en marcha y por dónde se le pregunta.
func (s Service) Running(ctx context.Context) (Conn, bool, error) {
	status, err := s.run(ctx, nil, "service", "status")
	url := strings.TrimSpace(string(status))
	if err != nil || !strings.HasPrefix(url, "http") { // si no, «stopped»
		return Conn{}, false, err
	}
	password, err := s.run(ctx, nil, "service", "get", "password")
	if err != nil {
		return Conn{}, false, err
	}
	return Conn{url: url, password: strings.TrimSpace(string(password))}, true, nil
}

// Active son las sesiones que están respondiendo.
func (s Service) Active(ctx context.Context, c Conn) (map[string]bool, error) {
	var out struct {
		Data map[string]json.RawMessage `json:"data"`
	}
	if err := s.api(ctx, c, &out, "session.active"); err != nil {
		return nil, err
	}
	active := map[string]bool{}
	for id := range out.Data {
		active[id] = true
	}
	return active, nil
}

// Session pregunta por una sesión.
func (s Service) Session(ctx context.Context, c Conn, id string) (Session, error) {
	if !sessionID.MatchString(id) {
		return Session{}, ErrNoSession
	}
	var out struct {
		Data *struct {
			Parent   string `json:"parentID"`
			Location struct {
				Directory string `json:"directory"`
			} `json:"location"`
			// Falta si la persona no lo eligió: responde el de su configuración.
			Model struct {
				ID       string `json:"id"`
				Provider string `json:"providerID"`
				Variant  string `json:"variant"`
			} `json:"model"`
			Time struct {
				Created int64 `json:"created"`
				Busy    int64 `json:"busy"`
				Idle    int64 `json:"idle"`
			} `json:"time"`
			Tokens *Tokens  `json:"tokens"`
			Cost   *float64 `json:"cost"`
		} `json:"data"`
	}
	if err := s.api(ctx, c, &out, "session.get", "--param", "sessionID="+id); err != nil {
		return Session{}, err
	}
	d := out.Data
	if d == nil || d.Time.Created == 0 || d.Tokens == nil || d.Cost == nil {
		return Session{}, errors.New("opencode session.get: unexpected answer")
	}
	return Session{
		Parent: d.Parent, Directory: d.Location.Directory,
		Created: millis(d.Time.Created), Busy: millis(d.Time.Busy), Idle: millis(d.Time.Idle),
		Provider: d.Model.Provider, Model: d.Model.ID, Variant: d.Model.Variant,
		Tokens: *d.Tokens, Cost: *d.Cost,
	}, nil
}

func millis(ms int64) time.Time {
	if ms == 0 {
		return time.Time{}
	}
	return time.UnixMilli(ms).UTC()
}

func (s Service) api(ctx context.Context, c Conn, into any, operation string, args ...string) error {
	// La contraseña, por el entorno: los argumentos los ve cualquiera del equipo.
	out, err := s.run(ctx, []string{"OPENCODE_PASSWORD=" + c.password}, append([]string{"api", operation, "--server", c.url}, args...)...)
	if err != nil {
		var refused struct {
			Tag string `json:"_tag"`
		}
		if json.Unmarshal(out, &refused) == nil && refused.Tag == "SessionNotFoundError" {
			return ErrNoSession
		}
		return err
	}
	if err := json.Unmarshal(out, into); err != nil {
		// Sin el error de encoding/json, que puede citar la respuesta.
		return fmt.Errorf("opencode %s: unexpected answer", operation)
	}
	return nil
}

// run hace una pregunta y devuelve lo que contesta, también si falla.
func (s Service) run(ctx context.Context, env []string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, callTimeout)
	defer cancel()
	out, err := s.Run(ctx, env, args...)
	if err != nil {
		return out, fmt.Errorf("opencode %s %s: %w", args[0], args[1], err)
	}
	return out, nil
}

// Find busca el binario de opencode: en el PATH y donde lo dejan sus instaladores,
// porque el daemon arranca con un PATH mínimo (launchd) o con el que había al
// instalarlo.
func Find() (string, bool) {
	for _, dir := range append([]string{""}, installDirs()...) {
		if p, err := exec.LookPath(filepath.Join(dir, "opencode")); err == nil {
			return p, true
		}
	}
	return "", false
}

func installDirs() []string {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil
	}
	in := func(parts ...string) string { return filepath.Join(append([]string{home}, parts...)...) }
	dirs := []string{
		in(".opencode", "bin"), // su instalador
		in(".local", "bin"), in(".bun", "bin"), in(".local", "share", "mise", "shims"),
		in(".volta", "bin"), in(".npm-global", "bin"), in(".yarn", "bin"),
	}
	switch runtime.GOOS {
	case "windows": // la de Chocolatey no: ya está en el PATH, y si falta puede crearla cualquiera
		dirs = append(dirs, in("scoop", "shims"), in("AppData", "Roaming", "npm"), in("AppData", "Local", "mise", "shims"),
			in("AppData", "Local", "Volta", "bin"), in("AppData", "Local", "pnpm"), in("AppData", "Local", "pnpm", "bin"), in("AppData", "Local", "Yarn", "bin"))
		// Con fnm, npm deja los globales junto a node.exe. El nvm de Windows sí está en el PATH.
		dirs = append(dirs, nodeBins(in("AppData", "Roaming", "fnm", "node-versions"), "installation")...)
		return append(dirs, nodeBins(in(".fnm", "node-versions"), "installation")...)
	case "darwin":
		dirs = append(dirs, "/opt/homebrew/bin", "/usr/local/bin", in("Library", "pnpm"), in("Library", "pnpm", "bin"))
		dirs = append(dirs, nodeBins(in("Library", "Application Support", "fnm", "node-versions"), "installation", "bin")...)
	default:
		dirs = append(dirs, "/home/linuxbrew/.linuxbrew/bin", "/usr/local/bin", in(".local", "share", "pnpm"), in(".local", "share", "pnpm", "bin"))
	}
	dirs = append(dirs, nodeBins(in(".local", "share", "fnm", "node-versions"), "installation", "bin")...)
	dirs = append(dirs, nodeBins(in(".fnm", "node-versions"), "installation", "bin")...) // la de versiones antiguas
	return append(dirs, nodeBins(in(".nvm", "versions", "node"), "bin")...)
}

// nodeBins son las carpetas de npm global de cada versión de node que hay en dir, la
// última primero. No se sabe cuál usa la persona.
func nodeBins(dir string, bin ...string) (out []string) {
	versions, _ := os.ReadDir(dir) // si no está, no hay ninguna
	slices.SortStableFunc(versions, func(x, y os.DirEntry) int {
		c, _ := semver.Compare(y.Name(), x.Name())
		return c
	})
	for _, v := range versions {
		out = append(out, filepath.Join(append([]string{dir, v.Name()}, bin...)...))
	}
	return out
}
