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
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/vscode"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/service"
)

type setup struct {
	env      service.Env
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
	if _, err := vscode.ApplySettings(s.settings, vscode.OutFile("linux", forge.Root())); err != nil {
		t.Fatal(err)
	}
	return s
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

	r, err := Run(context.Background(), Options{Service: s.env, GOOS: "linux", StopTimeout: 5 * time.Second})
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
	if _, err := os.Stat(s.settings + vscode.BackupSuffix); err != nil {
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
	if r.Purged || len(r.Changed) != 1 || len(r.Removed) != 1 {
		t.Errorf("report = %+v", r)
	}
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
		s.env.Getenv = func(name string) string {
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
		if _, err := Run(context.Background(), Options{Service: s.env, GOOS: "linux", Purge: true, StopTimeout: 5 * time.Second}); err != nil {
			t.Fatal(err)
		}
		<-stopped
		if asked == 0 || len(spawned) != 0 {
			t.Errorf("%s: spawned %q after asking %d times", p, spawned, asked)
		}
	}
}

func TestUninstallPurge(t *testing.T) {
	s := newSetup(t)
	r, err := Run(context.Background(), Options{Service: s.env, GOOS: "linux", Purge: true, StopTimeout: time.Second})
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
			r, err := Run(context.Background(), Options{Service: s.env, GOOS: "linux", Purge: true, StopTimeout: 300 * time.Millisecond})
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
