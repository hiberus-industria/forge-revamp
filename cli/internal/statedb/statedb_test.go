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

// Al actualizar, lo apartado por un 404 o un 408 vuelve a la cola, una vez.
func TestUpgradeRequeuesWhatTheProxyRejected(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "state.db")
	db, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := db.Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	dead := func(id, reason, payload, at string) {
		t.Helper()
		exec("INSERT INTO dead_letter (event_id, payload, reason, failed_at) VALUES (?, ?, ?, ?)", id, []byte(payload), reason, at)
	}
	// Como la deja la versión anterior, con la migración 4 por aplicar.
	exec("PRAGMA user_version = 3")
	dead("b", "http_408", `{"eventId":"b","parserRev":3}`, "2026-12-20T10:00:01Z")
	dead("a", "http_404", `{"eventId":"a","parserRev":2}`, "2026-12-20T10:00:00Z")
	dead("queued", "http_404", `{"eventId":"queued","parserRev":1}`, "2026-12-20T10:00:02Z")
	dead("bad", "http_400", `{"eventId":"bad","parserRev":1}`, "2026-12-20T10:00:00Z")
	dead("conflict", "conflict", `{"eventId":"conflict","parserRev":1}`, "2026-12-20T10:00:00Z")
	dead("broken", "http_404", `{`, "2026-12-20T10:00:00Z")
	// Una relectura ya encoló una versión más nueva: gana.
	exec("INSERT INTO outbox (event_id, parser_rev, payload, enqueued_at) VALUES ('queued', 5, ?, 'x')", []byte(`{"parserRev":5}`))
	_ = db.Close()

	if db, err = Open(ctx, path); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	list := func(q string) string {
		t.Helper()
		var s string
		if err := db.QueryRow(q).Scan(&s); err != nil {
			t.Fatal(err)
		}
		return s
	}
	got := list("SELECT group_concat(event_id || ':' || parser_rev || ':' || CAST(payload AS TEXT), ' ') FROM (SELECT * FROM outbox ORDER BY seq)")
	want := `queued:5:{"parserRev":5} a:2:{"eventId":"a","parserRev":2} b:3:{"eventId":"b","parserRev":3}`
	if got != want {
		t.Fatalf("outbox = %s\nwant     %s", got, want)
	}
	if got := list("SELECT group_concat(event_id, ' ') FROM (SELECT * FROM dead_letter ORDER BY event_id)"); got != "bad broken conflict" {
		t.Fatalf("dead_letter = %s", got)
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
