package device_test

import (
	"context"
	"errors"
	"path/filepath"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/device"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

func TestRegistrationIsReadBackAndReplaced(t *testing.T) {
	ctx := context.Background()
	db, err := statedb.Open(ctx, filepath.Join(t.TempDir(), "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })

	if _, err := device.ID(ctx, db); !errors.Is(err, device.ErrNotRegistered) {
		t.Fatalf("sin registrar: %v", err)
	}
	if r, err := device.Load(ctx, db); err != nil || r != (device.Registration{}) {
		t.Fatalf("sin registrar: %+v %v", r, err)
	}
	for _, want := range []device.Registration{
		{ID: "dev-1", Owner: "ana@forge.test", Server: "https://a.test"},
		{ID: "dev-2", Owner: "ana@forge.test", Server: "https://b.test"},
	} {
		if err := device.Save(ctx, db, want); err != nil {
			t.Fatal(err)
		}
		if got, err := device.Load(ctx, db); err != nil || got != want {
			t.Fatalf("got %+v %v, want %+v", got, err, want)
		}
		if id, err := device.ID(ctx, db); err != nil || id != want.ID {
			t.Fatalf("id = %q %v", id, err)
		}
	}
}
