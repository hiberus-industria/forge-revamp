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
	// 5 · P4.2a: los traductores. cursors pasa a ser la de sus fuentes, y la de los
	// recolectores cambia de nombre: con las mismas claves, unos pisarían a otros.
	`ALTER TABLE cursors RENAME TO collector_cursors;
	CREATE TABLE cursors (
		source      TEXT PRIMARY KEY,
		position    TEXT NOT NULL,
		state       TEXT NOT NULL,
		updated_at  TEXT NOT NULL
	);
	CREATE TABLE waiting_calls (
		event_id    TEXT PRIMARY KEY,
		source      TEXT NOT NULL,
		tool_kind   TEXT NOT NULL,
		session_id  TEXT NOT NULL,
		seen_at     TEXT NOT NULL,
		again_at    TEXT NOT NULL,
		line        BLOB NOT NULL
	);
	CREATE INDEX waiting_calls_again ON waiting_calls (source, again_at);
	CREATE TABLE session_folders (
		source      TEXT NOT NULL,
		session_id  TEXT NOT NULL,
		agent_id    TEXT NOT NULL,
		at          TEXT NOT NULL,
		until       TEXT,
		path        TEXT,
		repo        TEXT,
		branch      TEXT,
		PRIMARY KEY (source, session_id, agent_id, at)
	);`,
	// 6 · P4.2c: la cuenta de cada sesión de opencode. Las medidas van como en el contrato:
	// la entrada sin la caché y la salida con el razonamiento. En session_totals son las de
	// la línea base.
	`CREATE TABLE session_totals (
		session_id   TEXT PRIMARY KEY,
		created_at   TEXT NOT NULL,
		parent_id    TEXT,
		provider     TEXT NOT NULL,
		model        TEXT NOT NULL,
		effort       TEXT NOT NULL,
		input        INTEGER NOT NULL DEFAULT 0,
		output       INTEGER NOT NULL DEFAULT 0,
		cache_read   INTEGER NOT NULL DEFAULT 0,
		cache_write  INTEGER NOT NULL DEFAULT 0,
		cost_usd     REAL    NOT NULL DEFAULT 0,
		baseline_at  TEXT,
		settled_at   TEXT,
		compacted    INTEGER NOT NULL DEFAULT 0
	);
	CREATE TABLE session_calls (
		event_id     TEXT PRIMARY KEY,
		session_id   TEXT    NOT NULL,
		occurred_at  TEXT    NOT NULL,
		parser_rev   INTEGER NOT NULL,
		provider     TEXT    NOT NULL,
		model        TEXT    NOT NULL,
		input        INTEGER NOT NULL,
		output       INTEGER NOT NULL,
		cache_read   INTEGER NOT NULL,
		cache_write  INTEGER NOT NULL,
		cost_usd     REAL    NOT NULL
	);
	CREATE INDEX session_calls_session ON session_calls (session_id, occurred_at);`,
}

// Open abre (o crea) la base y la deja en la última versión. Varios procesos
// (daemon, statusline, status) la comparten: WAL, espera ante bloqueos y
// transacciones que toman el bloqueo de escritura al empezar, porque una que lee
// antes de escribir no espera: falla si otro ha escrito entre medias.
func Open(ctx context.Context, path string) (*sql.DB, error) {
	q := url.Values{}
	q.Add("_pragma", "busy_timeout(5000)")
	q.Add("_pragma", "journal_mode(WAL)")
	q.Add("_pragma", "foreign_keys(1)")
	q.Add("_txlock", "immediate")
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
	for {
		v, err := version(db.QueryRowContext(ctx, readVersion))
		if err != nil {
			return err
		}
		if v > len(migrations) {
			return fmt.Errorf("state db version %d is newer than this CLI (%d): update forge", v, len(migrations))
		}
		if v == len(migrations) {
			return nil
		}
		if err := migrateFrom(ctx, db, v); err != nil {
			return err
		}
	}
}

// migrateFrom aplica la migración que va después de la versión v. No hace nada si otro
// proceso la ha aplicado mientras este esperaba el bloqueo.
func migrateFrom(ctx context.Context, db *sql.DB, v int) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin migration %d: %w", v+1, err)
	}
	if now, err := version(tx.QueryRowContext(ctx, readVersion)); err != nil || now != v {
		return errors.Join(err, tx.Rollback())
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
	return nil
}

const readVersion = "PRAGMA user_version"

func version(row *sql.Row) (int, error) {
	var v int
	if err := row.Scan(&v); err != nil {
		return 0, fmt.Errorf("read state db version: %w", err)
	}
	return v, nil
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
