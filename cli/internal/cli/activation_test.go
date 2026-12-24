package cli

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/activation"
	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/channels"
	"github.com/hiberus-industria/forge/cli/internal/config"
	"github.com/hiberus-industria/forge/cli/internal/credentials"
	"github.com/hiberus-industria/forge/cli/internal/daemon"
	"github.com/hiberus-industria/forge/cli/internal/device"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/journal"
	"github.com/hiberus-industria/forge/cli/internal/receiver"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
	"github.com/hiberus-industria/forge/cli/internal/translate"
)

// person es una persona con la sesión iniciada en un home temporal, y un sistema de mentira:
// un WSL sin systemd cuyo guardián es la propia prueba.
type person struct {
	t   *testing.T
	dir string
	l   local
	db  *sql.DB
	srv *tokenServer
	// open: el puerto atiende.
	open atomic.Bool
	// stuck: el guardián no llega a abrirlo.
	stuck bool
	// guard es su guardián, si se ha lanzado, y daemon, la versión del daemon que lanza él ("" = ninguno).
	guard  *service.Lock
	daemon string
}

func newPerson(t *testing.T, vars map[string]string) *person {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("changes the registry of whoever runs it")
	}
	ctx := context.Background()
	p := &person{t: t, dir: t.TempDir()}
	srv := newTokenServer(t)
	srv.channels = []api.Channel{{ToolKind: "claude_code", Provider: "anthropic"}}
	p.srv = srv
	env := map[string]string{"HOME": p.dir, config.ServerURLEnv: srv.URL, home.DevEnv: "", "PATH": filepath.Join(p.dir, "bin") + ":/usr/bin:/bin", "WSL_DISTRO_NAME": "test",
		NoEnsureEnv:     "1", // lanzaría este mismo binario como daemon
		"XDG_DATA_HOME": "", "XDG_STATE_HOME": "", "XDG_CACHE_HOME": "", "OTEL_EXPORTER_OTLP_ENDPOINT": "", "CLAUDE_CODE_ENABLE_TELEMETRY": ""}
	for _, name := range placeVars {
		env[name] = ""
	}
	for name, value := range env {
		t.Setenv(name, value)
	}
	for name, value := range vars {
		t.Setenv(name, value)
	}
	var err error
	p.l, err = openLocal()
	must(t, err)
	p.db, err = statedb.Open(ctx, p.l.home.StateDB())
	must(t, err)
	t.Cleanup(func() { _ = p.db.Close() })
	must(t, p.l.credentials().Save(credentials.Credentials{ServerURL: srv.URL, AccessToken: "a", Expiry: time.Now().Add(time.Hour)}))
	must(t, device.Save(ctx, p.db, device.Registration{ID: "0193f2a1-7c4e-7b2a-9d3f-5e6a7b8c9d0e", Server: srv.URL}))

	system, root, run := serviceEnv, systemRoot, systemRun
	t.Cleanup(func() { serviceEnv, systemRoot, systemRun = system, root, run })
	systemRoot = t.TempDir()
	systemRun = func(_ context.Context, name string, _ ...string) ([]byte, error) {
		return nil, errors.New("no " + name + " here")
	}
	serviceEnv = func(h home.Home) (service.Env, error) {
		e, err := system(h)
		e.Platform, e.Exe = service.WSL, filepath.Join(p.dir, "bin", "forge")
		e.SystemdBooted = func() bool { return false }
		e.Run = func(context.Context, string, ...string) error { return errors.New("no systemctl here") }
		e.PortFree = func(int) bool { return !p.open.Load() }
		e.Probe = func(context.Context, int, string) error {
			if !p.open.Load() {
				return receiver.ErrTaken
			}
			return nil
		}
		e.Spawn = func(string, ...string) error {
			guard, err := service.TryLock(h.SupervisorLock())
			if err != nil {
				return err
			}
			p.guard = guard
			t.Cleanup(func() { _ = guard.Unlock() })
			p.open.Store(!p.stuck)
			if p.daemon != "" {
				dctx, stop := context.WithCancel(ctx)
				done := make(chan error, 1)
				go func() { done <- runDaemon(dctx, p.daemon, daemonOpts{interval: time.Minute, exe: e.Exe}) }()
				t.Cleanup(func() { stop(); must(t, <-done) })
			}
			return nil
		}
		return e, err
	}
	return p
}

func (p *person) write(name, s string) {
	p.t.Helper()
	path := filepath.Join(p.dir, name)
	must(p.t, os.MkdirAll(filepath.Dir(path), 0o755))
	must(p.t, os.WriteFile(path, []byte(s), 0o700))
}

func (p *person) read(name string) string {
	b, _ := os.ReadFile(filepath.Join(p.dir, name))
	return string(b)
}

// run ejecuta un comando de forge y da lo que escribe.
func (p *person) run(version string, args ...string) (string, error) {
	p.t.Helper()
	return p.output(func() error {
		root := NewRoot(version)
		root.SetArgs(args)
		root.SetOut(os.Stdout)
		return root.ExecuteContext(context.Background())
	})
}

// output es lo que escribe do.
func (p *person) output(do func() error) (string, error) {
	p.t.Helper()
	out, err := os.Create(filepath.Join(p.t.TempDir(), "out"))
	must(p.t, err)
	stdout := os.Stdout
	os.Stdout = out
	err = do()
	os.Stdout = stdout
	must(p.t, out.Close())
	b, _ := os.ReadFile(out.Name())
	return string(b), err
}

func (p *person) stage(version string) activation.Stage {
	p.t.Helper()
	s, err := activation.Load(context.Background(), p.db, version)
	must(p.t, err)
	return s
}

const forgeURL = "http://127.0.0.1:47319"

func TestSetupActivatesTheTools(t *testing.T) {
	elsewhere := filepath.Join(t.TempDir(), "claude")
	p := newPerson(t, map[string]string{"CLAUDE_CONFIG_DIR": elsewhere})
	p.write("bin/opencode", `#!/bin/sh
case "$1 $2" in
"service status") echo stopped ;;
"service set") echo "$5" > "$HOME/endpoint" ;;
"service get") cat "$HOME/endpoint" 2>/dev/null || true ;;
esac
`)
	p.write(".config/opencode/opencode.json", "{}")
	p.write(".codex/config.toml", "model = \"m\"\n")
	must(t, os.MkdirAll(elsewhere, 0o755))

	out, err := p.run("2.0.0", "setup", "--yes")
	if err != nil {
		t.Fatalf("setup: %v\n%s", err, out)
	}
	for _, want := range []string{"✓ Servicio", "Listas: Claude Code, opencode, Codex.", "codex app-server daemon restart", filepath.Join(elsewhere, "settings.json"), "opencode run", "wsl --shutdown"} {
		if !strings.Contains(out, want) {
			t.Errorf("falta %q en:\n%s", want, out)
		}
	}
	settings, _ := os.ReadFile(filepath.Join(elsewhere, "settings.json"))
	if !strings.Contains(string(settings), forgeURL) || !strings.Contains(p.read(".codex/config.toml"), forgeURL) {
		t.Errorf("not configured: %s\n%s", settings, p.read(".codex/config.toml"))
	}
	if s := p.stage("2.0.0"); s.Collecting {
		t.Errorf("stage = %+v", s)
	}

	// El daemon no ve el entorno del terminal: usa lo que guardó setup.
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	t.Setenv("PATH", "")
	h, err := p.l.harness(context.Background(), p.db)
	must(t, err)
	if h.Var("CLAUDE_CONFIG_DIR") != elsewhere || h.opencodeBin != filepath.Join(p.dir, "bin", "opencode") || h.opencode() == nil || h.Port != 47319 {
		t.Errorf("saved: CLAUDE_CONFIG_DIR %q, opencode %q, port %d", h.Var("CLAUDE_CONFIG_DIR"), h.opencodeBin, h.Port)
	}
	if h, err := p.l.harness(context.Background(), nil); err != nil || h.opencode() != nil {
		t.Errorf("without a database: %v, %v", h.opencodeBin, err)
	}

	if out, err := p.run("2.0.0", "status"); err != nil || !strings.Contains(out, "codex app-server daemon restart") || !strings.Contains(out, "config.toml.forge-backup") {
		t.Errorf("status: %v\n%s", err, out)
	}
}

// El daemon de la versión nueva lo hace todo solo, y sin puerto no cambia nada.
func TestTheDaemonActivatesAfterAnUpdate(t *testing.T) {
	ctx := context.Background()
	p := newPerson(t, nil)
	p.write(".claude/settings.json", `{"model": "opus"}`)
	must(t, statedb.Set(ctx, p.db, daemon.LastPassKey, "2026-12-01T09:00:00Z")) // de antes
	exe := filepath.Join(p.dir, "bin", "forge")
	pass := func() {
		t.Helper()
		must(t, runDaemon(ctx, "2.0.0", daemonOpts{once: true, exe: exe}))
	}
	p.stuck = true
	pass() // lanza el guardián, y le deja el sitio
	for range 2 {
		pass()
		if s := p.stage("2.0.0"); !s.Collecting || !s.Pending || p.read(".claude/settings.json") != `{"model": "opus"}` {
			t.Fatalf("closed port: %+v, settings %s", s, p.read(".claude/settings.json"))
		}
	}
	if out, err := p.run("2.0.0", "status"); err != nil || !strings.Contains(out, "Sin configurar") {
		t.Errorf("status: %v\n%s", err, out)
	}
	p.open.Store(true)
	pass()
	if s := p.stage("2.0.0"); s.Collecting || s.Pending || !strings.Contains(p.read(".claude/settings.json"), forgeURL) {
		t.Fatalf("open port: %+v, settings %s", s, p.read(".claude/settings.json"))
	}
	out, err := p.run("2.0.0", "status")
	if err != nil || !strings.Contains(out, "Cierra Claude Code") || strings.Contains(out, "Harnesses") {
		t.Errorf("status: %v\n%s", err, out)
	}

	// La persona lo quita: el daemon no insiste, y forge doctor --fix lo vuelve a poner.
	p.write(".claude/settings.json", `{"model": "opus"}`)
	pass()
	if s := p.read(".claude/settings.json"); s != `{"model": "opus"}` {
		t.Errorf("repaired on its own: %s", s)
	}
	out, _ = p.run("2.0.0", "doctor", "--fix") // sale con 1: aquí no hay daemon
	if !strings.Contains(p.read(".claude/settings.json"), forgeURL) || !strings.Contains(out, "settings.json.forge-backup") {
		t.Errorf("doctor --fix:\n%s\nsettings: %s", out, p.read(".claude/settings.json"))
	}
}

// Con FORGE_HOME el servicio y las herramientas serían los de quien desarrolla: ni el daemon ni
// los comandos tocan nada, tampoco en un centro que ya usaba otra versión.
func TestDevelopmentActivatesNothing(t *testing.T) {
	ctx := context.Background()
	p := newPerson(t, nil)
	for _, dir := range []string{".claude", ".codex", ".config/opencode", ".config/Code/User", ".vscode-server"} {
		must(t, os.MkdirAll(filepath.Join(p.dir, dir), 0o755))
	}
	p.write(".profile", "export A=1\n")
	p.write("bin/copilot", "")
	must(t, statedb.Set(ctx, p.db, daemon.LastPassKey, "2026-12-01T09:00:00Z"))
	files := func() (out []string) {
		must(t, filepath.WalkDir(p.dir, func(path string, d fs.DirEntry, err error) error {
			if err == nil && d.IsDir() && path == p.l.home.Root() {
				return filepath.SkipDir
			}
			if err == nil && !d.IsDir() {
				b, _ := os.ReadFile(path)
				out = append(out, path+"\n"+string(b))
			}
			return err
		}))
		return out
	}
	before := files()
	t.Setenv(home.DevEnv, p.l.home.Root())
	must(t, runDaemon(ctx, "2.0.0", daemonOpts{once: true, exe: filepath.Join(p.dir, "bin", "forge")}))
	for _, args := range [][]string{{"setup", "--yes"}, {"doctor", "--fix"}} {
		if out, err := p.run("2.0.0", args...); !errors.Is(err, errDevActivation) {
			t.Errorf("%v: %v\n%s", args, err, out)
		}
	}
	// Una compilación de desarrollo tampoco, aunque lea el centro de verdad.
	t.Setenv(home.DevEnv, "")
	must(t, runDaemon(ctx, "dev", daemonOpts{once: true, exe: filepath.Join(p.dir, "bin", "forge")}))
	if got := files(); !slices.Equal(got, before) || p.open.Load() {
		t.Errorf("changed:\n%s", strings.Join(got, "\n"))
	}
}

// spend deja en el transcript de Claude Code una llamada que solo lee su recolector.
func (p *person) spend() {
	p.write(".claude/projects/x/s.jsonl", `{"type":"assistant","sessionId":"s","version":"2.1.336","cwd":"/home/ana/a","timestamp":"`+time.Now().UTC().Format(time.RFC3339Nano)+
		`","requestId":"r1","uuid":"u1","message":{"id":"m1","role":"assistant","model":"claude-haiku-5-5","usage":{"input_tokens":1,"output_tokens":2}}}`+"\n")
}

// updated deja el equipo como uno que viene de un CLI sin telemetría.
func (p *person) updated() {
	p.t.Helper()
	must(p.t, statedb.Set(context.Background(), p.db, daemon.LastPassKey, "2026-12-01T09:00:00Z"))
}

// Donde aún leen los recolectores, forge setup y forge doctor --fix dejan que el daemon haga su
// última pasada: lo gastado desde la anterior también se cuenta.
func TestNothingSpentIsLostOnTheWay(t *testing.T) {
	for _, args := range [][]string{{"setup", "--yes"}, {"doctor", "--fix"}} {
		t.Run(args[0], func(t *testing.T) {
			p := newPerson(t, nil)
			p.write(".claude/settings.json", `{"model": "opus"}`)
			p.updated()
			p.spend()
			p.daemon = "2.0.0"
			out, _ := p.run("2.0.0", args...) // doctor sale con 1: aquí no hay servicio
			if got := p.srv.received(); got != "claude_code" {
				t.Errorf("sent %q", got)
			}
			if s := p.stage("2.0.0"); s != (activation.Stage{}) || !strings.Contains(p.read(".claude/settings.json"), forgeURL) {
				t.Errorf("stage %+v, settings %s", s, p.read(".claude/settings.json"))
			}
			if !strings.Contains(out, "settings.json.forge-backup") || !strings.Contains(out, "Cierra Claude Code") {
				t.Errorf("does not tell what the daemon did:\n%s", out)
			}
		})
	}
}

// forge setup suelta el bloqueo poco después de arrancar el daemon: su primera pasada lo espera, para
// no dejar a la persona un minuto mirando.
func TestTheFirstPassWaitsForForgeSetup(t *testing.T) {
	ctx := context.Background()
	p := newPerson(t, nil)
	setup, err := p.l.lockActivation(ctx)
	must(t, err)
	a, err := p.l.daemonActivation(p.db, "2.0.0")
	must(t, err)
	time.AfterFunc(50*time.Millisecond, func() { _ = setup.Unlock() })
	lock, err := a.Lock(ctx)
	must(t, err)
	must(t, lock.Unlock())
}

// Si el daemon tarda, se dice, y no se configura nada a espaldas de los recolectores.
func TestTheDaemonFinishesLater(t *testing.T) {
	was := activationWait
	activationWait = 0
	t.Cleanup(func() { activationWait = was })
	p := newPerson(t, nil)
	p.write(".claude/settings.json", `{"model": "opus"}`)
	p.updated()
	for _, args := range [][]string{{"setup", "--yes"}, {"doctor", "--fix"}} {
		out, _ := p.run("2.0.0", args...)
		if s := p.stage("2.0.0"); !strings.Contains(out, "Sin configurar todavía") || !s.Collecting || !s.Pending || p.read(".claude/settings.json") != `{"model": "opus"}` {
			t.Errorf("%v: %+v, settings %s\n%s", args, s, p.read(".claude/settings.json"), out)
		}
	}
}

// Con «Ahora no», forge setup no configura nada ni lo deja pendiente, y dice quién cuenta el uso.
func TestDeclinedSetup(t *testing.T) {
	ctx := context.Background()
	for want, prepare := range map[string]func(*person){
		"Forge no cuenta su uso": func(*person) {},
		"sigue leyendo su uso":   (*person).updated,
		"No se ha cambiado nada": func(p *person) { _, err := p.run("2.0.0", "setup", "--yes"); must(t, err) },
	} {
		t.Run(want, func(t *testing.T) {
			p := newPerson(t, nil)
			p.write(".claude/settings.json", `{"model": "opus"}`)
			prepare(p)
			before := p.read(".claude/settings.json")
			out, err := p.output(func() error {
				_, err := runActivation(ctx, p.l, p.db, "2.0.0", nil, nil, false)
				return err
			})
			if err != nil || !strings.Contains(out, want) {
				t.Errorf("%v\n%s", err, out)
			}
			if s := p.stage("2.0.0"); s.Pending || p.read(".claude/settings.json") != before {
				t.Errorf("stage %+v, settings %s", s, p.read(".claude/settings.json"))
			}
		})
	}
}

// forge status no promete que Forge lo volverá a intentar a quien dijo que no.
func TestStatusAfterDeclining(t *testing.T) {
	ctx := context.Background()
	p := newPerson(t, nil)
	p.updated()
	a := p.l.activation(p.db, "2.0.0", func(context.Context) error { return errors.New("el puerto está ocupado") })
	if err := a.OpenPort(ctx); err == nil {
		t.Fatal("the port is open")
	}
	if out, err := p.run("2.0.0", "status"); err != nil || !strings.Contains(out, "el puerto está ocupado") {
		t.Fatalf("before: %v\n%s", err, out)
	}
	// Y opencode, que estaba respondiendo.
	must(t, statedb.Set(ctx, p.db, "activation_report", `{"port":"el puerto está ocupado","tools":[{"kind":"opencode","state":"waiting","at":"`+time.Now().UTC().Format(time.RFC3339)+`"}]}`))
	if out, err := p.run("2.0.0", "status"); err != nil || !strings.Contains(out, "la configura cuando acabe") {
		t.Fatalf("waiting: %v\n%s", err, out)
	}
	_, err := a.Decline(ctx)
	must(t, err)
	if out, err := p.run("2.0.0", "status"); err != nil || strings.Contains(out, "Sin configurar") || strings.Contains(out, "volver") || strings.Contains(out, "la configura cuando acabe") {
		t.Errorf("after: %v\n%s", err, out)
	}
}

// Quien desinstala, reinstala y dice que no, o solo inicia sesión, empieza como en un equipo nuevo:
// Forge no configura nada, tampoco al actualizarse. Diciendo que sí, vuelve a contar.
func TestReinstallAsksAgain(t *testing.T) {
	ctx := context.Background()
	const mine = `{"model": "opus"}`
	p := newPerson(t, nil)
	exe := filepath.Join(p.dir, "bin", "forge")
	p.write(".claude/settings.json", mine)
	setup := func(accepted bool) string {
		t.Helper()
		out, err := p.output(func() error {
			_, err := runActivation(ctx, p.l, p.db, "2.0.0", nil, nil, accepted)
			return err
		})
		must(t, err)
		return out
	}
	untouched := func(when string) {
		t.Helper()
		for _, version := range []string{"2.0.0", "2.1.0"} {
			must(t, runDaemon(ctx, version, daemonOpts{once: true, exe: exe}))
			if s := p.stage(version); s != (activation.Stage{}) || p.read(".claude/settings.json") != mine {
				t.Errorf("%s, daemon %s: %+v, settings %s", when, version, s, p.read(".claude/settings.json"))
			}
		}
		if out, err := p.run("2.1.0", "status"); err != nil || strings.Contains(out, "Telemetría de las herramientas") {
			t.Errorf("%s, status: %v\n%s", when, err, out)
		}
	}

	setup(true)
	if s := p.read(".claude/settings.json"); !strings.Contains(s, forgeURL) {
		t.Fatalf("not configured: %s", s)
	}
	must(t, p.guard.Unlock()) // si no, se espera a que pare
	p.write("bin/forge", "")
	if out, err := p.run("2.0.0", "uninstall", "--yes"); err != nil {
		t.Fatalf("uninstall: %v\n%s", err, out)
	}
	untouched("only logged in")
	if out := setup(false); !strings.Contains(out, "Forge no cuenta su uso") {
		t.Errorf("declined:\n%s", out)
	}
	untouched("declined")
	if setup(true); !strings.Contains(p.read(".claude/settings.json"), forgeURL) {
		t.Errorf("accepted: %s", p.read(".claude/settings.json"))
	}
}

// forge uninstall limpia la carpeta que guardó forge setup, aunque este terminal no la conozca.
func TestUninstallUsesTheSavedFolders(t *testing.T) {
	elsewhere := filepath.Join(t.TempDir(), "codex")
	p := newPerson(t, map[string]string{"CODEX_HOME": elsewhere})
	const mine = "model = \"m\"\n"
	file := filepath.Join(elsewhere, "config.toml")
	must(t, os.MkdirAll(elsewhere, 0o755))
	must(t, os.WriteFile(file, []byte(mine), 0o600))
	p.write("bin/forge", "")
	if out, err := p.run("2.0.0", "setup", "--yes"); err != nil {
		t.Fatalf("setup: %v\n%s", err, out)
	}
	if b, _ := os.ReadFile(file); !strings.Contains(string(b), forgeURL) {
		t.Fatalf("not configured: %s", b)
	}
	t.Setenv("CODEX_HOME", "")
	must(t, p.guard.Unlock()) // si no, se espera a que pare
	if out, err := p.run("2.0.0", "uninstall", "--yes"); err != nil {
		t.Errorf("uninstall: %v\n%s", err, out)
	}
	if b, err := os.ReadFile(file); err != nil || string(b) != mine {
		t.Errorf("left behind: %s, %v", b, err)
	}
}

// El daemon pregunta al opencode que guardó forge setup: en su PATH no está.
func TestTheDaemonAsksTheSavedOpencode(t *testing.T) {
	ctx := context.Background()
	p := newPerson(t, nil)
	p.write("odd/opencode", "#!/bin/sh\necho \"$*\" >> \"$HOME/asked\"\necho stopped\n")
	must(t, statedb.Set(ctx, p.db, opencodeBinKey, filepath.Join(p.dir, "odd", "opencode")))
	now := time.Now().UTC()
	must(t, journal.NewWriter(p.l.home.Telemetry(), "receiver").Append([]journal.Line{{
		Kind: journal.Call, Source: "opencode", Name: "SessionStep.attempt", Start: now, End: now, Trace: "f0", Span: "0a",
		Attrs: map[string]any{"session.id": "ses_1", "gen_ai.provider.name": "mock", "gen_ai.request.model": "m", "gen_ai.usage.input_tokens": json.Number("1"), "gen_ai.usage.output_tokens": json.Number("1")},
	}}))
	r := p.l.translators(p.db, slog.New(slog.DiscardHandler))
	for range 2 { // la segunda pregunta por la sesión que espera
		for _, tool := range r.Tools() {
			_, err := r.Pass(ctx, tool, channels.Filter{}, false)
			must(t, err)
		}
	}
	if got := p.read("asked"); !strings.Contains(got, "service status") {
		t.Errorf("asked %q", got)
	}
}

// Con la telemetría puesta, lo que digan los recolectores no vale: fallaría sin motivo.
func TestDoctorForgetsTheCollectors(t *testing.T) {
	ctx := context.Background()
	p := newPerson(t, nil)
	p.write(".claude/settings.json", "{}")
	p.updated()
	const undetected = "No detectado en este equipo" // lo dice de los que faltan, y aquí faltan tres
	doctor := func() string {
		out, _ := p.run("2.0.0", "doctor") // sale con 1: aquí no hay servicio
		return out
	}
	if out := doctor(); !strings.Contains(out, undetected) {
		t.Fatalf("while they read:\n%s", out)
	}
	_, err := p.l.activation(p.db, "2.0.0", func(context.Context) error { return nil }).Run(ctx)
	must(t, err)
	if out := doctor(); strings.Contains(out, undetected) || !strings.Contains(out, "Servicio") {
		t.Errorf("activated:\n%s", out)
	}
}

func TestResyncSince(t *testing.T) {
	now := time.Date(2026, 12, 24, 23, 30, 0, 0, time.UTC) // el 25 en Madrid
	for since, want := range map[string]string{
		"2026-12-25": "2026-12-24T23:00:00Z", "2026-11-25": "2026-11-24T23:00:00Z",
		"2026-11-24": "", "2026-12-26": "", "24/12/2026": "",
	} {
		got, err := resyncSince(since, now)
		if (err == nil) != (want != "") || err == nil && got.UTC().Format(time.RFC3339) != want {
			t.Errorf("%s = %s, %v; want %q", since, got, err, want)
		}
	}
}

// El primer día que acepta forge resync está entero en el diario, también sus primeras horas, que son
// del día UTC anterior.
func TestTheJournalReachesTheFirstDayOfResync(t *testing.T) {
	dir := t.TempDir()
	file := func(day time.Time) string {
		return filepath.Join(dir, day.UTC().Format(time.DateOnly)+".receiver.jsonl")
	}
	start := time.Now()
	for days := journal.Keep - 2; days < journal.Keep+5; days++ {
		must(t, os.WriteFile(file(start.AddDate(0, 0, -days)), nil, 0o600))
	}
	must(t, journal.NewWriter(dir, "receiver").Append([]journal.Line{{Kind: journal.Call}})) // poda
	now := time.Now()                                                                        // después: si ha cambiado el día, el límite es más reciente
	oldest, err := resyncSince(now.In(translate.Madrid).AddDate(0, 0, -journal.Keep).Format(time.DateOnly), now)
	must(t, err)
	if _, err := os.Stat(file(oldest)); err != nil {
		t.Errorf("the journal does not reach %s: %v", oldest, err)
	}
	if _, err := os.Stat(file(start.AddDate(0, 0, -journal.Keep-4))); err == nil {
		t.Error("the journal keeps everything")
	}
}

// forge resync vale para todas las herramientas del diario, también las que nunca tuvieron
// recolector.
func TestResyncCommand(t *testing.T) {
	p := newPerson(t, nil)
	today := time.Now().In(translate.Madrid).Format(time.DateOnly)
	if out, err := p.run("2.0.0", "resync", "--tool", "kiro", "--since", today); err == nil || !strings.Contains(err.Error(), "claude_code, codex, copilot_cli, copilot_vscode, opencode") {
		t.Errorf("unknown tool: %v\n%s", err, out)
	}
	if out, err := p.run("2.0.0", "resync", "--tool", "codex", "--since", today); err != nil || !strings.Contains(out, "Relectura de Codex") {
		t.Errorf("codex: %v\n%s", err, out)
	}
	if pending, err := translate.PendingResyncs(context.Background(), p.db, "codex"); err != nil || len(pending) != 1 {
		t.Errorf("pending = %+v, %v", pending, err)
	}
}
