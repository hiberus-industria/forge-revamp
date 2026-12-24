package statedb

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"testing"
)

// openAt crea la base como la dejaba la versión anterior a la migración que va después.
func openAt(t *testing.T, path string, version int) *sql.DB {
	t.Helper()
	all := migrations
	defer func() { migrations = all }()
	migrations = all[:version]
	db, err := Open(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	return db
}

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
	db := openAt(t, path, 3)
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
	dead("b", "http_408", `{"eventId":"b","parserRev":3}`, "2026-12-20T10:00:01Z")
	dead("a", "http_404", `{"eventId":"a","parserRev":2}`, "2026-12-20T10:00:00Z")
	dead("queued", "http_404", `{"eventId":"queued","parserRev":1}`, "2026-12-20T10:00:02Z")
	dead("bad", "http_400", `{"eventId":"bad","parserRev":1}`, "2026-12-20T10:00:00Z")
	dead("conflict", "conflict", `{"eventId":"conflict","parserRev":1}`, "2026-12-20T10:00:00Z")
	dead("broken", "http_404", `{`, "2026-12-20T10:00:00Z")
	// Una relectura ya encoló una versión más nueva: gana.
	exec("INSERT INTO outbox (event_id, parser_rev, payload, enqueued_at) VALUES ('queued', 5, ?, 'x')", []byte(`{"parserRev":5}`))
	_ = db.Close()

	db, err := Open(ctx, path)
	if err != nil {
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

// La base del CLI publicado (0.6.0 está en la versión 4) conserva la posición de sus
// recolectores, su cola y sus relecturas, y los traductores empiezan sin nada.
func TestUpgradeKeepsTheCollectorsPosition(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.db")
	db := openAt(t, path, 4)
	for _, q := range []string{
		`INSERT INTO cursors (tool_kind, cursor, since, updated_at) VALUES ('claude_code', '{"files":{}}', '2026-12-01T00:00:00Z', 'x')`,
		`INSERT INTO outbox (event_id, parser_rev, payload, enqueued_at) VALUES ('a', 1, '{}', 'x')`,
		`INSERT INTO resync_requests (id, tool_kind, since, local, requested_at) VALUES ('r', 'opencode', 'x', 1, 'x')`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	_ = db.Close()
	db, err := Open(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	for q, want := range map[string]string{
		"SELECT tool_kind || cursor || since FROM collector_cursors":                                                            `claude_code{"files":{}}2026-12-01T00:00:00Z`,
		"SELECT (SELECT COUNT(*) FROM outbox) || ' ' || (SELECT COUNT(*) FROM resync_requests)":                                 "1 1",
		"SELECT (SELECT COUNT(*) FROM cursors) + (SELECT COUNT(*) FROM waiting_calls) + (SELECT COUNT(*) FROM session_folders)": "0",
		"SELECT (SELECT COUNT(*) FROM session_totals) + (SELECT COUNT(*) FROM session_calls)":                                   "0",
	} {
		var got string
		if err := db.QueryRow(q).Scan(&got); err != nil || got != want {
			t.Errorf("%s = %q, %v; want %q", q, got, err, want)
		}
	}
}

// Tras actualizar, el daemon y un comando pueden abrir la base a la vez: uno la migra y los
// demás lo esperan.
func TestUpgradeFromSeveralProcesses(t *testing.T) {
	for range 10 {
		path := filepath.Join(t.TempDir(), "state.db")
		db := openAt(t, path, 4)
		if _, err := db.Exec(`INSERT INTO cursors (tool_kind, cursor, since, updated_at) VALUES ('claude_code', '{}', 'x', 'x')`); err != nil {
			t.Fatal(err)
		}
		_ = db.Close()
		const openers = 4
		errs := make(chan error, openers)
		for range openers {
			go func() {
				db, err := Open(context.Background(), path)
				if err == nil {
					var n int
					err = errors.Join(db.QueryRow("SELECT COUNT(*) FROM collector_cursors").Scan(&n), db.Close())
					if err == nil && n != 1 {
						err = fmt.Errorf("%d cursors", n)
					}
				}
				errs <- err
			}()
		}
		for range openers {
			if err := <-errs; err != nil {
				t.Error(err)
			}
		}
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
