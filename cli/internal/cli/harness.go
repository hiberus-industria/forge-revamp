package cli

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/activation"
	"github.com/hiberus-industria/forge/cli/internal/config"
	"github.com/hiberus-industria/forge/cli/internal/daemon"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/opencode"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/tools"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/userenv"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/semver"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

// placeVars son las variables con las que la persona mueve la carpeta de una herramienta. El
// daemon no ve las de su shell: forge setup las guarda en settings.
var placeVars = []string{"CLAUDE_CONFIG_DIR", "CODEX_HOME", "COPILOT_HOME", "XDG_CONFIG_HOME", opencode.ConfigEnv}

const (
	placeKey       = "tool_place." // más el nombre de la variable
	opencodeBinKey = "opencode_bin"
)

// harness es lo que hace falta de este equipo para tocar la configuración de sus
// herramientas.
type harness struct {
	harnesscfg.Env
	// opencodeBin es dónde estaba opencode en el PATH de la persona al ejecutar forge setup.
	opencodeBin string
}

// systemRoot y systemRun son la raíz del sistema y quien ejecuta sus programas (launchctl). Son
// var solo para las pruebas: la variable de Copilot CLI de macOS es de toda la sesión, y no
// cuelga del home.
var (
	systemRoot = ""
	systemRun  = func(ctx context.Context, name string, args ...string) ([]byte, error) {
		return exec.CommandContext(ctx, name, args...).Output()
	}
)

// harness lee el equipo con lo que guardó forge setup (nada, sin db). Lo del entorno de este
// proceso gana.
func (l local) harness(ctx context.Context, db *sql.DB) (harness, error) {
	system, err := serviceEnv(l.home)
	if err != nil {
		return harness{}, err
	}
	places, err := savedPlaces(ctx, db)
	if err != nil {
		return harness{}, err
	}
	// Se relee: al instalar el servicio en WSL se elige el puerto.
	cfg, err := config.Load(l.home.Config())
	if err != nil {
		return harness{}, err
	}
	wsl := system.Platform == service.WSL
	return harness{opencodeBin: places[opencodeBinKey], Env: harnesscfg.Env{
		UserHome: system.UserHome, ForgeHome: l.home.Root(), ForgeExe: system.Exe, GOOS: runtime.GOOS, WSL: wsl, Port: cfg.TelemetryPort(wsl),
		UserEnv: userenv.New(),
		Getenv: func(name string) string {
			if v := os.Getenv(name); v != "" {
				return v
			}
			return places[placeKey+name]
		},
		Root: systemRoot, Run: systemRun,
	}}, nil
}

// savedHarness es harness para forge uninstall, que cierra la base de datos antes de borrar
// nada. Una ilegible no impide desinstalar.
func (l local) savedHarness(ctx context.Context) (harness, error) {
	db, err := statedb.Open(ctx, l.home.StateDB())
	if err != nil {
		return l.harness(ctx, nil) //nolint:nilerr // solo faltan las carpetas guardadas
	}
	h, err := l.harness(ctx, db)
	return h, errors.Join(err, db.Close())
}

// savedPlaces es lo que guardó savePlaces, por ajuste.
func savedPlaces(ctx context.Context, db *sql.DB) (map[string]string, error) {
	out := map[string]string{}
	if db == nil {
		return out, nil
	}
	keys := []string{opencodeBinKey}
	for _, name := range placeVars {
		keys = append(keys, placeKey+name)
	}
	for _, key := range keys {
		v, err := optional(statedb.Get(ctx, db, key))
		if err != nil {
			return nil, err
		}
		out[key] = v
	}
	return out, nil
}

// savePlaces guarda lo que solo se ve desde el terminal de la persona: dónde tiene sus
// herramientas.
func savePlaces(ctx context.Context, db *sql.DB, e harnesscfg.Env) error {
	var errs []error
	keep := func(key, value string) {
		if value == "" {
			errs = append(errs, statedb.Delete(ctx, db, key))
			return
		}
		errs = append(errs, statedb.Set(ctx, db, key, value))
	}
	for _, name := range placeVars {
		v := os.Getenv(name)
		if !filepath.IsAbs(v) { // una relativa depende de dónde se ejecute
			v = ""
		}
		keep(placeKey+name, v)
	}
	bin, _ := e.Program("opencode")
	keep(opencodeBinKey, bin)
	return errors.Join(errs...)
}

// opencode ejecuta el de este equipo; nil si no se encuentra.
func (h harness) opencode() opencode.Run { return opencode.Installed(h.Env, h.opencodeBin) }

func (h harness) tools() []harnesscfg.Tool { return tools.All(h.opencode()) }

// errDevActivation: con FORGE_HOME el servicio y las herramientas serían los de verdad de
// quien desarrolla, apuntando a un centro de pruebas.
var errDevActivation = errors.New("con " + home.DevEnv + " (desarrollo) no se instala el servicio ni se configuran tus herramientas")

// released dice si es una versión publicada. Una compilación de desarrollo no se instala.
func released(version string) bool {
	_, ok := semver.Compare(version, version)
	return ok
}

func devHome() bool { return os.Getenv(home.DevEnv) != "" }

// activation activa este equipo con el servicio que deje svc.
func (l local) activation(db *sql.DB, version string, svc func(context.Context) error) activation.Activation {
	return activation.Activation{
		DB: db, Version: version, Service: svc, Now: time.Now,
		Machine: func(ctx context.Context) (harnesscfg.Env, []harnesscfg.Tool, error) {
			h, err := l.harness(ctx, db)
			return h.Env, h.tools(), err
		},
	}
}

// activationWait es lo que espera un comando de la persona a que el daemon suelte la activación,
// porque está leyendo o activando, o a que termine la suya. Es var solo para las pruebas.
var activationWait = 2 * time.Minute

// lockActivation retiene la activación para un comando de la persona.
func (l local) lockActivation(ctx context.Context) (*service.Lock, error) {
	lock, err := activation.Lock(ctx, l.home, activationWait)
	if errors.Is(err, service.ErrLocked) {
		return nil, errors.New("Forge está configurando tus herramientas en segundo plano: vuelve a probar en unos minutos") //nolint:staticcheck // lo lee la persona
	}
	return lock, err
}

// configureTools es lo que hacen forge setup y forge doctor --fix con el puerto ya atendiendo y lock
// tomado. Donde aún leen los recolectores empieza el daemon: solo él puede hacer su última pasada, y
// sin ella se perdería lo gastado desde la anterior. Aquí se le espera y se cuenta lo que ha hecho.
func (l local) configureTools(ctx context.Context, a activation.Activation, lock *service.Lock) (activation.Report, error) {
	stage, err := activation.Load(ctx, a.DB, a.Version)
	if err != nil {
		return activation.Report{}, err
	}
	if stage.Collecting {
		if err := lock.Unlock(); err != nil {
			return activation.Report{}, err
		}
		if done, err := waitLastRead(ctx, a); err != nil || !done {
			return activation.Report{InBackground: !done}, err
		}
		if lock, err = l.lockActivation(ctx); err != nil {
			return activation.Report{}, err
		}
		defer func() { _ = lock.Unlock() }()
	}
	return a.Configure(ctx)
}

// waitLastRead espera a que el daemon retire los recolectores. done = lo ha hecho a tiempo.
func waitLastRead(ctx context.Context, a activation.Activation) (done bool, err error) {
	for end := time.Now().Add(activationWait); ; {
		stage, err := activation.Load(ctx, a.DB, a.Version)
		if err != nil || !stage.Collecting {
			return err == nil, err
		}
		if !time.Now().Before(end) {
			return false, nil
		}
		select {
		case <-ctx.Done():
			return false, fmt.Errorf("wait for the last read: %w", ctx.Err())
		case <-time.After(200 * time.Millisecond):
		}
	}
}

// daemonActivation es la del propio daemon (daemon.Activation).
type daemonActivation struct {
	activation.Activation
	home home.Home
}

// daemonLockWait es lo que espera el daemon a un comando de la persona. forge setup lo suelta poco
// después de arrancarlo y se queda esperando su primera pasada: la siguiente es un minuto más tarde.
const daemonLockWait = 10 * time.Second

func (a daemonActivation) Lock(ctx context.Context) (*service.Lock, error) {
	return activation.Lock(ctx, a.home, daemonLockWait)
}

// daemonActivation deja al día el equipo tras actualizarse el CLI, o nil si no toca: en
// desarrollo tocaría las herramientas de quien desarrolla.
func (l local) daemonActivation(db *sql.DB, version string) (daemon.Activation, error) {
	if devHome() || !released(version) {
		return nil, nil //nolint:nilnil // sin ella el daemon no activa nada
	}
	e, err := serviceEnv(l.home)
	if err != nil {
		return nil, err
	}
	sync := func(ctx context.Context) error { return service.Sync(ctx, e) }
	return daemonActivation{Activation: l.activation(db, version, sync), home: l.home}, nil
}
