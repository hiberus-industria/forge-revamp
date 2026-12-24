// Package statedb abre ~/forge/state/state.db (SQLite sin CGO) y aplica sus
// migraciones, solo hacia delante, con PRAGMA user_version.
package statedb

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"

	_ "modernc.org/sqlite" // driver "sqlite"
)

// migrations se aplican en orden; la posición + 1 es la versión. Nunca se
// edita una ya publicada: se añade otra.
var migrations = []string{
	// 1 · P1.3b1: cola de envío, eventos rechazados, ajustes y descartados por canal.
	`CREATE TABLE outbox (
		seq          INTEGER PRIMARY KEY AUTOINCREMENT,
		event_id     TEXT    NOT NULL UNIQUE,
		parser_rev   INTEGER NOT NULL,
		payload      BLOB    NOT NULL,
		enqueued_at  TEXT    NOT NULL
	);
	CREATE TABLE dead_letter (
		event_id     TEXT PRIMARY KEY,
		payload      BLOB NOT NULL,
		reason       TEXT NOT NULL,
		detail       TEXT,
		failed_at    TEXT NOT NULL
	);
	CREATE TABLE settings (
		key   TEXT PRIMARY KEY,
		value TEXT NOT NULL
	);
	CREATE TABLE discarded_channels (
		tool_kind    TEXT    NOT NULL,
		provider_raw TEXT    NOT NULL,
		count        INTEGER NOT NULL,
		PRIMARY KEY (tool_kind, provider_raw)
	);`,
	// 2 · P1.4a: cursores y estado de los recolectores (D104) y relecturas (D56).
	`CREATE TABLE cursors (
		tool_kind    TEXT PRIMARY KEY,
		cursor       TEXT NOT NULL,
		since        TEXT NOT NULL,
		updated_at   TEXT NOT NULL
	);
	CREATE TABLE collector_state (
		tool_kind        TEXT PRIMARY KEY,
		detected         INTEGER NOT NULL,
		harness_version  TEXT,
		status           TEXT NOT NULL,
		reason           TEXT,
		detail           TEXT,
		status_since     TEXT NOT NULL,
		created_at       TEXT NOT NULL,
		last_attempt_at  TEXT,
		last_output_at   TEXT,
		quiet_since      TEXT,
		last_event_at    TEXT,
		malformed        TEXT NOT NULL
	);
	CREATE TABLE resync_requests (
		id           TEXT PRIMARY KEY,
		tool_kind    TEXT NOT NULL,
		since        TEXT NOT NULL,
		local        INTEGER NOT NULL,
		requested_at TEXT NOT NULL
	);
	CREATE TABLE resync_done (
		id        TEXT PRIMARY KEY,
		tool_kind TEXT NOT NULL,
		done_at   TEXT NOT NULL
	);`,
	// 3 · P1.7a: lo enviado por herramienta (resumen de forge setup).
	`CREATE TABLE sent_totals (
		tool_kind TEXT PRIMARY KEY,
		events    INTEGER NOT NULL,
		cost_usd  REAL    NOT NULL,
		credits   REAL    NOT NULL
	);`,
	// 4 · P5.2b: vuelve a la cola lo que se apartó por un 404 o un 408, que
	// daba el proxy y no Forge (D216).
	`INSERT INTO outbox (event_id, parser_rev, payload, enqueued_at)
		SELECT event_id, COALESCE(json_extract(CAST(payload AS TEXT), '$.parserRev'), 1), payload,
			strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
		FROM dead_letter
		WHERE reason IN ('http_404', 'http_408') AND json_valid(CAST(payload AS TEXT))
		ORDER BY failed_at
		ON CONFLICT (event_id) DO UPDATE SET parser_rev = excluded.parser_rev, payload = excluded.payload
		WHERE excluded.parser_rev > outbox.parser_rev;
	DELETE FROM dead_letter
		WHERE reason IN ('http_404', 'http_408') AND json_valid(CAST(payload AS TEXT));`,
}

// Open abre (o crea) la base y la deja en la última versión. Varios procesos
// (daemon, statusline, status) la comparten: WAL y espera ante bloqueos.
func Open(ctx context.Context, path string) (*sql.DB, error) {
	q := url.Values{}
	q.Add("_pragma", "busy_timeout(5000)")
	q.Add("_pragma", "journal_mode(WAL)")
	q.Add("_pragma", "foreign_keys(1)")
	db, err := sql.Open("sqlite", "file:"+path+"?"+q.Encode())
	if err != nil {
		return nil, fmt.Errorf("open state db: %w", err)
	}
	if err := migrate(ctx, db); err != nil {
		return nil, errors.Join(err, db.Close())
	}
	return db, nil
}

func migrate(ctx context.Context, db *sql.DB) error {
	var current int
	if err := db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&current); err != nil {
		return fmt.Errorf("read state db version: %w", err)
	}
	if current > len(migrations) {
		return fmt.Errorf("state db version %d is newer than this CLI (%d): update forge", current, len(migrations))
	}
	for v := current; v < len(migrations); v++ {
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			return fmt.Errorf("begin migration %d: %w", v+1, err)
		}
		if _, err := tx.ExecContext(ctx, migrations[v]); err != nil {
			return errors.Join(fmt.Errorf("apply migration %d: %w", v+1, err), tx.Rollback())
		}
		if _, err := tx.ExecContext(ctx, fmt.Sprintf("PRAGMA user_version = %d", v+1)); err != nil {
			return errors.Join(fmt.Errorf("set version %d: %w", v+1, err), tx.Rollback())
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("commit migration %d: %w", v+1, err)
		}
	}
	return nil
}

// ErrNotFound indica que un ajuste no existe.
var ErrNotFound = errors.New("setting not found")

// Get lee un ajuste.
func Get(ctx context.Context, db *sql.DB, key string) (string, error) {
	var v string
	err := db.QueryRowContext(ctx, "SELECT value FROM settings WHERE key = ?", key).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", fmt.Errorf("read setting %s: %w", key, err)
	}
	return v, nil
}

// Set escribe un ajuste.
func Set(ctx context.Context, db *sql.DB, key, value string) error {
	_, err := db.ExecContext(ctx,
		`INSERT INTO settings (key, value) VALUES (?, ?)
		 ON CONFLICT (key) DO UPDATE SET value = excluded.value`, key, value)
	if err != nil {
		return fmt.Errorf("write setting %s: %w", key, err)
	}
	return nil
}

// Delete borra un ajuste (no falla si no existe).
func Delete(ctx context.Context, db *sql.DB, key string) error {
	if _, err := db.ExecContext(ctx, "DELETE FROM settings WHERE key = ?", key); err != nil {
		return fmt.Errorf("delete setting %s: %w", key, err)
	}
	return nil
}
