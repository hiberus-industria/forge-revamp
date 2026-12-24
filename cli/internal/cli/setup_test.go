package cli

import (
	"bytes"
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/credentials"
	"github.com/hiberus-industria/forge/cli/internal/device"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

// En WSL sin systemd, forge setup acaba enseñando cómo activarlo.
func TestPrintSystemdHint(t *testing.T) {
	shown := func(p service.Platform, systemd bool) string {
		var out bytes.Buffer
		printSystemdHint(&out, service.Env{Platform: p, SystemdBooted: func() bool { return systemd }}, "")
		return out.String()
	}
	if got := shown(service.WSL, false); !strings.Contains(got, "sudo tee -a /etc/wsl.conf") {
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
