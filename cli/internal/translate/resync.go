package translate

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"fmt"
	"time"
)

// Execer es *sql.DB o *sql.Tx.
type Execer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

// Querier es *sql.DB o *sql.Tx.
type Querier interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// Resync es una petición de relectura (D56): forge resync o el servidor en la
// respuesta del heartbeat (D104).
type Resync struct {
	ID    string
	Kind  string
	Since time.Time
	// Local es true si la pidió la persona con forge resync (no se confirma
	// al servidor).
	Local bool
}

// RequestResync anota una relectura; el daemon la aplica en la siguiente
// pasada: vuelve a leer desde Since. Una
// petición ya anotada o ya hecha (mismo id) no se repite.
func RequestResync(ctx context.Context, db *sql.DB, r Resync, now time.Time) error {
	if r.ID == "" {
		b := make([]byte, 8)
		_, _ = rand.Read(b)
		r.ID, r.Local = "local-"+hex.EncodeToString(b), true
	}
	_, err := db.ExecContext(ctx, `
		INSERT INTO resync_requests (id, tool_kind, since, local, requested_at)
		SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM resync_done WHERE id = ?)
		ON CONFLICT (id) DO NOTHING`,
		r.ID, r.Kind, stamp(r.Since), r.Local, stamp(now), r.ID)
	if err != nil {
		return fmt.Errorf("record resync %s: %w", r.Kind, err)
	}
	return nil
}

// PendingResyncs devuelve las relecturas pendientes de un tool.kind.
func PendingResyncs(ctx context.Context, db Querier, kind string) ([]Resync, error) {
	rows, err := db.QueryContext(ctx, "SELECT id, since, local FROM resync_requests WHERE tool_kind = ? ORDER BY id", kind)
	if err != nil {
		return nil, fmt.Errorf("read resync requests: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []Resync
	for rows.Next() {
		r := Resync{Kind: kind}
		var since string
		if err := rows.Scan(&r.ID, &since, &r.Local); err != nil {
			return nil, fmt.Errorf("scan resync request: %w", err)
		}
		r.Since = unstamp(since)
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate resync requests: %w", err)
	}
	return out, nil
}

// CompleteResyncs cierra las relecturas aplicadas; las del servidor quedan
// para confirmarlas en el heartbeat.
func CompleteResyncs(ctx context.Context, tx *sql.Tx, done []Resync, now time.Time) error {
	for _, r := range done {
		if _, err := tx.ExecContext(ctx, "DELETE FROM resync_requests WHERE id = ?", r.ID); err != nil {
			return fmt.Errorf("close resync %s: %w", r.ID, err)
		}
		if r.Local {
			continue
		}
		if _, err := tx.ExecContext(ctx,
			"INSERT INTO resync_done (id, tool_kind, done_at) VALUES (?, ?, ?) ON CONFLICT (id) DO NOTHING",
			r.ID, r.Kind, stamp(now)); err != nil {
			return fmt.Errorf("record resync done %s: %w", r.ID, err)
		}
	}
	return nil
}

// ResyncDone devuelve los ids de relecturas del servidor ya hechas.
func ResyncDone(ctx context.Context, db Querier) ([]string, error) {
	rows, err := db.QueryContext(ctx, "SELECT id FROM resync_done ORDER BY id")
	if err != nil {
		return nil, fmt.Errorf("read resync done: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scan resync done: %w", err)
		}
		out = append(out, id)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate resync done: %w", err)
	}
	return out, nil
}

// ForgetResyncDone borra las confirmaciones que el servidor ya recibió.
func ForgetResyncDone(ctx context.Context, db Execer, ids []string) error {
	for _, id := range ids {
		if _, err := db.ExecContext(ctx, "DELETE FROM resync_done WHERE id = ?", id); err != nil {
			return fmt.Errorf("forget resync done %s: %w", id, err)
		}
	}
	return nil
}
