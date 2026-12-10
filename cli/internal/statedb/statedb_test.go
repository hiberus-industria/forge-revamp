package statedb

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
)

func TestOpenIsIdempotentAndSettingsRoundTrip(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "state.db")
	db, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Get(ctx, db, "k"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Get missing = %v", err)
	}
	if err := Set(ctx, db, "k", "v1"); err != nil {
		t.Fatal(err)
	}
	if err := Set(ctx, db, "k", "v2"); err != nil {
		t.Fatal(err)
	}
	_ = db.Close()

	db, err = Open(ctx, path) // reabrir no vuelve a migrar
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if v, err := Get(ctx, db, "k"); err != nil || v != "v2" {
		t.Fatalf("Get = %q, %v", v, err)
	}
	var version int
	_ = db.QueryRow("PRAGMA user_version").Scan(&version)
	if version != len(migrations) {
		t.Fatalf("user_version = %d", version)
	}
}

func TestOpenRejectsNewerSchema(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "state.db")
	db, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = db.Exec("PRAGMA user_version = 999")
	_ = db.Close()
	if _, err := Open(ctx, path); err == nil {
		t.Fatal("opened a state db from a newer CLI")
	}
}
