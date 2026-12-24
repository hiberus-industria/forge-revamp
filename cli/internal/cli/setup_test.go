package cli

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/credentials"
	"github.com/hiberus-industria/forge/cli/internal/device"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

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
