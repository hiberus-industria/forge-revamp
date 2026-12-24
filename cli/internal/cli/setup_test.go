package cli

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/config"
	"github.com/hiberus-industria/forge/cli/internal/credentials"
	"github.com/hiberus-industria/forge/cli/internal/daemon"
	"github.com/hiberus-industria/forge/cli/internal/device"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/receiver"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

// En WSL sin systemd, forge setup acaba enseñando cómo activarlo. El servicio es de
// mentira: ni guardián ni systemctl.
func TestSetupShowsHowToEnableSystemd(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("WSL only")
	}
	ctx := context.Background()
	dir := t.TempDir()
	srv := newTokenServer(t)
	for name, value := range map[string]string{"HOME": dir, config.ServerURLEnv: srv.URL, home.DevEnv: "", "PATH": "", "CLAUDE_CONFIG_DIR": "", "COPILOT_HOME": "",
		"XDG_CONFIG_HOME": "", "XDG_DATA_HOME": "", "XDG_STATE_HOME": "", "XDG_CACHE_HOME": ""} {
		t.Setenv(name, value)
	}
	l, err := openLocal()
	must(t, err)
	if l.home.Root() != filepath.Join(dir, "forge") {
		t.Fatalf("home = %s", l.home.Root())
	}
	db, err := statedb.Open(ctx, l.home.StateDB())
	must(t, err)
	defer func() { _ = db.Close() }()
	must(t, l.credentials().Save(credentials.Credentials{ServerURL: srv.URL, AccessToken: "a", Expiry: time.Now().Add(time.Hour)}))
	must(t, device.Save(ctx, db, device.Registration{ID: "dev-1", Server: srv.URL}))

	opened := false
	system := serviceEnv
	defer func() { serviceEnv = system }()
	serviceEnv = func(h home.Home) (service.Env, error) {
		e, err := system(h)
		e.Platform = service.WSL
		e.SystemdBooted = func() bool { return false }
		e.Run = func(context.Context, string, ...string) error { return errors.New("no systemctl here") }
		e.PortFree = func(int) bool { return true }
		e.Probe = func(context.Context, int, string) error {
			if !opened {
				return receiver.ErrClosed
			}
			return nil
		}
		e.Spawn = func(string, ...string) error {
			guard, err := service.TryLock(h.SupervisorLock())
			if err != nil {
				return err
			}
			t.Cleanup(func() { _ = guard.Unlock() })
			opened = true
			return statedb.Set(ctx, db, daemon.LastPassKey, time.Now().UTC().Format(time.RFC3339))
		}
		return e, err
	}
	setup := func() string {
		t.Helper()
		out, err := os.Create(filepath.Join(dir, "out"))
		must(t, err)
		stdout := os.Stdout
		os.Stdout = out
		cmd := newSetupCmd()
		cmd.SetArgs([]string{"--yes"})
		err = cmd.ExecuteContext(ctx)
		os.Stdout = stdout
		must(t, out.Close())
		b, _ := os.ReadFile(out.Name())
		if err != nil {
			t.Fatalf("setup: %v\n%s", err, b)
		}
		return string(b)
	}
	const hint = "sudo tee -a /etc/wsl.conf"
	if got := setup(); !strings.Contains(got, "✓ Servicio") || strings.Count(got, "wsl --shutdown") != 1 {
		t.Errorf("setup:\n%s", got)
	}

	// Solo ahí: ni con systemd ni fuera de WSL.
	shown := func(p service.Platform, systemd bool) string {
		var out bytes.Buffer
		printSystemdHint(&out, service.Env{Platform: p, SystemdBooted: func() bool { return systemd }}, "")
		return out.String()
	}
	if got := shown(service.WSL, false); !strings.Contains(got, hint) {
		t.Errorf("hint = %q", got)
	}
	for _, got := range []string{shown(service.WSL, true), shown(service.Linux, false), shown(service.MacOS, false), shown(service.Windows, false)} {
		if got != "" {
			t.Errorf("hint = %q", got)
		}
	}
}

// Los procesos de fondo no lanzan otros al arrancar: el guardián arrancaría otro guardián.
func TestBackgroundCommandsDoNotEnsure(t *testing.T) {
	root := NewRoot("test")
	for _, name := range []string{"daemon", "receiver", service.GuardCommand} {
		cmd, _, err := root.Find([]string{name})
		if err != nil || cmd.Name() != name || cmd.Annotations[noEnsure] == "" {
			t.Errorf("%s: %v, annotations %v", name, err, cmd.Annotations)
		}
	}
}

func TestSetupAsksForLoginOnlyWhenNeeded(t *testing.T) {
	ctx := context.Background()
	l := local{home: home.At(t.TempDir()), server: "https://forge.example.com"}
	if err := l.home.Ensure(); err != nil {
		t.Fatal(err)
	}
	db, err := statedb.Open(ctx, l.home.StateDB())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	expect := func(want bool, when string) {
		t.Helper()
		if got, err := needsLogin(ctx, l, db); err != nil || got != want {
			t.Fatalf("%s: needsLogin = %v, %v; want %v", when, got, err, want)
		}
	}

	expect(true, "sin credenciales")
	if err := l.credentials().Save(credentials.Credentials{AccessToken: "a"}); err != nil {
		t.Fatal(err)
	}
	expect(true, "sin dispositivo")
	if err := device.Save(ctx, db, device.Registration{ID: "dev-1"}); err != nil {
		t.Fatal(err)
	}
	expect(false, "con todo, de un CLI que no guardaba el servidor")
	if err := device.Save(ctx, db, device.Registration{ID: "dev-1", Server: "https://otro.example.com"}); err != nil {
		t.Fatal(err)
	}
	expect(true, "dispositivo de otro servidor")
	if err := device.Save(ctx, db, device.Registration{ID: "dev-1", Server: l.server}); err != nil {
		t.Fatal(err)
	}
	expect(false, "con todo")
	if err := l.credentials().Save(credentials.Credentials{AccessToken: "a", ServerURL: "https://otro.example.com"}); err != nil {
		t.Fatal(err)
	}
	expect(true, "sesión de otro servidor")
	if err := l.credentials().Save(credentials.Credentials{AccessToken: "a", ServerURL: l.server}); err != nil {
		t.Fatal(err)
	}
	expect(false, "con todo, otra vez")
	for _, reason := range []string{queue.BlockedSessionExpired, queue.BlockedDeviceRevoked, queue.BlockedNoAccess} {
		if err := queue.Block(ctx, db, reason, errors.New("x"), time.Now()); err != nil {
			t.Fatal(err)
		}
		expect(true, reason)
	}
}
