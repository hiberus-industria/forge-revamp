package uninstall

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/control"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/tools"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/vscode"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/service"
)

type setup struct {
	env      service.Env
	harness  harnesscfg.Env
	settings string
	original string
	cmds     []string
}

// newSetup instala Forge en un home temporal de Linux: binario, servicio de
// systemd y settings de VS Code con un valor previo de la persona.
func newSetup(t *testing.T) *setup {
	t.Helper()
	dir := t.TempDir()
	uh := filepath.Join(dir, "home")
	forge := home.At(filepath.Join(uh, "forge"))
	must(t, forge.Ensure())
	s := &setup{}
	s.env = service.Env{
		Platform: service.Linux, UserHome: uh, Forge: forge,
		Exe:    filepath.Join(uh, ".local", "bin", "forge"),
		Getenv: func(string) string { return "" },
		Run: func(_ context.Context, name string, args ...string) error {
			s.cmds = append(s.cmds, strings.Join(append([]string{name}, args...), " "))
			return nil
		},
		Spawn:         func(string, ...string) error { return nil },
		SystemdBooted: func() bool { return true },
	}
	write(t, s.env.Exe, "binary")
	write(t, filepath.Join(uh, ".config", "systemd", "user", "forge.service"), "[Unit]\n")
	s.settings = vscode.SettingsPath("linux", uh, s.env.Getenv)
	s.original = "{\n    \"editor.fontSize\": 14,\n}\n"
	write(t, s.settings, s.original)
	s.harness = harnesscfg.Env{UserHome: uh, ForgeHome: forge.Root(), ForgeExe: s.env.Exe, GOOS: "linux", Port: 47318, Getenv: s.env.Getenv, Root: dir}
	if _, err := (vscode.Tool{}).Apply(context.Background(), s.harness); err != nil {
		t.Fatal(err)
	}
	return s
}

func (s *setup) options() Options {
	return Options{Service: s.env, GOOS: "linux", Tools: tools.All(nil), Harness: s.harness, StopTimeout: 5 * time.Second}
}

// runDaemon simula un daemon en marcha: retiene el lock hasta recibir la
// señal de parada.
func runDaemon(t *testing.T, h home.Home) <-chan struct{} {
	t.Helper()
	lock, err := service.TryLock(h.DaemonLock())
	if err != nil {
		t.Fatal(err)
	}
	w := control.NewWatcher(h)
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		if k, ok := w.Wait(make(chan struct{}), 20*time.Millisecond); ok && k == control.Stop {
			_ = lock.Unlock()
		}
	}()
	return stopped
}

func TestUninstallKeepsForgeHome(t *testing.T) {
	s := newSetup(t)
	stopped := runDaemon(t, s.env.Forge)

	r, err := Run(context.Background(), s.options())
	if err != nil {
		t.Fatal(err)
	}
	<-stopped
	if r.StillRunning {
		t.Fatal("daemon not stopped")
	}
	if !contains(s.cmds, "systemctl --user stop forge.service") {
		t.Errorf("service not stopped: %v", s.cmds)
	}
	if got := read(t, s.settings); got != s.original {
		t.Errorf("VS Code settings not restored:\n%s", got)
	}
	if _, err := os.Stat(s.settings + textfile.BackupSuffix); err != nil {
		t.Errorf("backup removed: %v", err)
	}
	if _, err := os.Stat(s.env.Exe); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("binary left: %v", err)
	}
	if _, err := os.Stat(s.env.Forge.Config()); err != nil {
		t.Errorf("~/forge removed without --purge: %v", err)
	}
	if held, err := service.Held(s.env.Forge.SupervisorLock()); err != nil || held { // si no, en Windows --purge no podría borrarlo
		t.Errorf("the lock of the guard is still taken (%v)", err)
	}
	if r.Purged || len(r.Changed) != 2 || len(r.Removed) != 1 {
		t.Errorf("report = %+v", r)
	}
}

// Mientras se quita el servicio y hasta borrar los binarios, el daemon no puede activar nada: lo
// volvería a instalar. Si está activando y no acaba, se desinstala igual.
func TestNothingIsActivatedWhileUninstalling(t *testing.T) {
	s := newSetup(t)
	lock := s.env.Forge.ActivationLock()
	run, stopped := s.env.Run, false
	s.env.Run = func(ctx context.Context, name string, args ...string) error {
		if held, err := service.Held(lock); err != nil || !held {
			t.Errorf("%s %v without the activation lock (%v)", name, args, err)
		}
		stopped = true
		return run(ctx, name, args...)
	}
	o := s.options()
	o.Tools = append(o.Tools, watched{func() {
		if held, err := service.Held(lock); err != nil || !held {
			t.Errorf("the tools are cleaned without the activation lock (%v)", err)
		}
	}})
	if _, err := Run(context.Background(), o); err != nil || !stopped {
		t.Fatalf("Run = %v, service stopped %v", err, stopped)
	}
	if held, err := service.Held(lock); err != nil || held {
		t.Errorf("the activation lock is still taken (%v)", err)
	}

	s = newSetup(t)
	busy, err := service.TryLock(s.env.Forge.ActivationLock())
	must(t, err)
	defer func() { _ = busy.Unlock() }()
	if r, err := Run(context.Background(), s.options()); err != nil || len(r.Removed) != 1 || !contains(s.cmds, "systemctl --user stop forge.service") {
		t.Errorf("with the daemon activating: %+v, %v", r, err)
	}
}

// watched avisa cuando se quita su configuración.
type watched struct{ removed func() }

func (watched) Kind() string                                   { return "claude_code" }
func (watched) Detect(harnesscfg.Env) (d harnesscfg.Detection) { return d }
func (watched) Inspect(context.Context, harnesscfg.Env) (i harnesscfg.Inspection, err error) {
	return i, nil
}

func (watched) Apply(context.Context, harnesscfg.Env) (c harnesscfg.Change, err error) {
	return c, nil
}

func (w watched) Remove(context.Context, harnesscfg.Env) (c harnesscfg.Change, err error) {
	w.removed()
	return c, nil
}

// La statusline de una sesión abierta llama a forge también mientras se desinstala: no
// trae nada de vuelta.
func TestNothingComesBackWhileUninstalling(t *testing.T) {
	for _, p := range []service.Platform{service.Linux, service.WSL, service.Windows} {
		s := newSetup(t)
		stopped := runDaemon(t, s.env.Forge)
		s.env.Platform = p
		s.env.SystemdBooted = func() bool { return false }
		var spawned []string
		s.env.Spawn = func(_ string, args ...string) error { spawned = append(spawned, strings.Join(args, " ")); return nil }
		command, asked := s.env, 0
		s.harness.Getenv = func(name string) string {
			if name == "CLAUDE_CONFIG_DIR" { // se lee al quitar la configuración
				asked++
				if _, err := service.Ensure(context.Background(), command); err != nil {
					t.Error(err)
				}
			}
			return ""
		}
		if p == service.Windows {
			// Uninstall toca el registro: basta con lo que hay desde ahí.
			s.env.Platform = service.Linux
		}
		o := s.options()
		o.Purge = true
		if _, err := Run(context.Background(), o); err != nil {
			t.Fatal(err)
		}
		<-stopped
		if asked == 0 || len(spawned) != 0 {
			t.Errorf("%s: spawned %q after asking %d times", p, spawned, asked)
		}
	}
}

// En una distro sin systemd, el arranque de Forge y la variable de Copilot CLI van en el
// mismo fichero: los dos salen, y todo queda como antes.
func TestUninstallRestoresEveryFile(t *testing.T) {
	s := newSetup(t)
	ctx := context.Background()
	s.env.Platform, s.harness.WSL = service.WSL, true
	s.env.SystemdBooted = func() bool { return false }
	home := func(name string) string { return filepath.Join(s.env.UserHome, filepath.FromSlash(name)) }
	files := map[string]string{
		".claude/settings.json": `{"statusLine":{"type":"command","command":"mine"}}`,
		".codex/config.toml":    "model = \"m\"",
		".profile":              "export A=1",
		".bashrc":               "",
		".local/bin/copilot":    "",
	}
	for name, content := range files {
		write(t, home(name), content)
	}
	must(t, service.InstallDaemon(ctx, s.env))
	for _, tool := range s.options().Tools {
		_, err := tool.Apply(ctx, s.harness)
		must(t, err)
	}
	for _, m := range []textfile.Markers{textfile.ShellMarkers, textfile.CopilotMarkers} {
		if !strings.Contains(read(t, home(".profile")), m.Start) {
			t.Fatalf(".profile without %s", m.Start)
		}
	}
	if _, err := Run(ctx, s.options()); err != nil {
		t.Fatal(err)
	}
	for name, want := range files {
		if got := read(t, home(name)); got != want {
			t.Errorf("%s = %q, want %q", name, got, want)
		}
	}
}

// Una herramienta que falla no deja las demás a medias, y se dice qué queda por quitar.
func TestUninstallGoesOnIfAToolFails(t *testing.T) {
	s := newSetup(t)
	claude := filepath.Join(s.env.UserHome, ".claude", "settings.json")
	service := filepath.Join(s.env.UserHome, ".config", "opencode", "service.json")
	write(t, claude, `{"env": {"OTEL_EXPORTER_OTLP_ENDPOINT": "http://127.0.0.1:47318"`)
	write(t, service, `{"env": {"OTEL_EXPORTER_OTLP_ENDPOINT": "http://127.0.0.1:47318"}}`) // sin opencode en el PATH
	r, err := Run(context.Background(), s.options())
	if !errors.Is(err, ErrByHand) || err.Error() != ErrByHand.Error() { // los ficheros, en ByHand
		t.Fatalf("err = %v", err)
	}
	if len(r.ByHand) != 2 || r.ByHand[0].Path != claude || r.ByHand[1].Path != service {
		t.Errorf("by hand = %v", r.ByHand)
	}
	if got := read(t, s.settings); got != s.original || len(r.Removed) != 1 {
		t.Fatalf("report %+v, settings:\n%s", r, got)
	}
}

// Con state.db ilegible se desinstala igual, y se dice; si se borra con ~/forge, da lo mismo.
func TestUninstallWithABrokenStateDB(t *testing.T) {
	for _, purge := range []bool{false, true} {
		s := newSetup(t)
		write(t, s.env.Forge.StateDB(), strings.Repeat("not a database", 100))
		o := s.options()
		o.Purge = purge
		r, err := Run(context.Background(), o)
		if (err == nil) != purge || r.Purged != purge || len(r.Removed) != 1 || read(t, s.settings) != s.original {
			t.Errorf("purge %v: %+v, %v", purge, r, err)
		}
	}
}

func TestUninstallPurge(t *testing.T) {
	s := newSetup(t)
	o := s.options()
	o.Purge = true
	r, err := Run(context.Background(), o)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(s.env.Forge.Root()); !errors.Is(err, fs.ErrNotExist) || !r.Purged {
		t.Fatalf("~/forge not purged: %v, %+v", err, r)
	}
}

// Con el daemon o el receptor sin parar no se borra ~/forge: lo volverían a crear.
func TestUninstallPurgeWaitsForForgeToStop(t *testing.T) {
	for name, path := range map[string]func(home.Home) string{"daemon": home.Home.DaemonLock, "receiver": home.Home.ReceiverLock} {
		t.Run(name, func(t *testing.T) {
			s := newSetup(t)
			lock, err := service.TryLock(path(s.env.Forge)) // uno que no atiende la señal
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = lock.Unlock() }()
			o := s.options()
			o.Purge, o.StopTimeout = true, 300*time.Millisecond
			r, err := Run(context.Background(), o)
			if err == nil || !r.StillRunning || r.Purged {
				t.Fatalf("err = %v, report = %+v", err, r)
			}
			if _, err := os.Stat(s.env.Forge.Root()); err != nil {
				t.Fatalf("~/forge removed with Forge running: %v", err)
			}
		})
	}
}

// En Windows el forge.exe en uso se renombra a .old; el guardián y los .old de las
// actualizaciones, con versión o sin ella, se borran.
func TestRemoveBinariesWindows(t *testing.T) {
	dir := t.TempDir()
	exe := filepath.Join(dir, "forge.exe")
	for _, n := range []string{"forge.exe", "forge-daemon.exe", "forge.exe.old", "forge-daemon.exe.old", "forge.exe.0.6.0.old", "forge-daemon.exe.0.6.0.old"} {
		write(t, filepath.Join(dir, n), n)
	}
	removed, leftover, err := removeBinaries(exe, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(removed) != 5 || len(leftover) != 1 || leftover[0] != exe+".old" {
		t.Fatalf("removed %v, leftover %v", removed, leftover)
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 1 || entries[0].Name() != "forge.exe.old" || read(t, exe+".old") != "forge.exe" {
		t.Fatalf("dir = %v", entries)
	}
}

func contains(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func write(t *testing.T, p, s string) {
	t.Helper()
	must(t, os.MkdirAll(filepath.Dir(p), 0o755))
	must(t, os.WriteFile(p, []byte(s), 0o644))
}

func read(t *testing.T, p string) string {
	t.Helper()
	b, err := os.ReadFile(p)
	must(t, err)
	return string(b)
}
