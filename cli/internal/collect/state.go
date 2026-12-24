package collect

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// Estados de un recolector (heartbeat y forge status, D104).
const (
	StatusOK       = "ok"
	StatusUntested = "untested"
	StatusPaused   = "paused"
)

// Motivos de pausa (D104). Son códigos fijos: la SPA y forge status los
// traducen.
const (
	ReasonFormat            = "format_unrecognized"
	ReasonMalformedRatio    = "malformed_ratio"
	ReasonActiveWithoutData = "active_without_data"
)

// State es el estado persistente de un recolector (tabla collector_state).
// Solo lo escribe el ejecutor del daemon.
type State struct {
	Kind           string
	Detected       bool
	HarnessVersion string
	Status         string
	Reason         string
	Detail         string
	// StatusSince es desde cuándo está en Status.
	StatusSince time.Time
	CreatedAt   time.Time
	// LastAttemptAt es el último intento estando en pausa (reintento cada hora).
	LastAttemptAt time.Time
	// LastOutputAt es la última pasada aceptada que sacó eventos o malformados.
	LastOutputAt time.Time
	// QuietSince es la primera pasada con actividad en la fuente y sin datos
	// desde LastOutputAt (fuente activa sin datos, D104).
	QuietSince  time.Time
	LastEventAt time.Time
	// Malformed son los descartados acumulados por motivo.
	Malformed map[string]int64
}

// Paused dice si el recolector está en pausa.
func (s State) Paused() bool { return s.Status == StatusPaused }

// Execer es *sql.DB o *sql.Tx.
type Execer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

// Querier es *sql.DB o *sql.Tx.
type Querier interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

const stateColumns = `tool_kind, detected, harness_version, status, reason, detail, status_since,
	created_at, last_attempt_at, last_output_at, quiet_since, last_event_at, malformed`

// LoadState lee el estado de un recolector; si no existe, devuelve uno nuevo
// (ok, creado en now) sin guardarlo.
func LoadState(ctx context.Context, db Querier, kind string, now time.Time) (State, error) {
	row := db.QueryRowContext(ctx, "SELECT "+stateColumns+" FROM collector_state WHERE tool_kind = ?", kind)
	s, err := scanState(row)
	if errors.Is(err, sql.ErrNoRows) {
		return State{Kind: kind, Status: StatusOK, StatusSince: now.UTC(), CreatedAt: now.UTC(), Malformed: map[string]int64{}}, nil
	}
	return s, err
}

// ListStates lee el estado de todos los recolectores que han pasado alguna vez.
func ListStates(ctx context.Context, db Querier) ([]State, error) {
	rows, err := db.QueryContext(ctx, "SELECT "+stateColumns+" FROM collector_state ORDER BY tool_kind")
	if err != nil {
		return nil, fmt.Errorf("read collector state: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []State
	for rows.Next() {
		s, err := scanState(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate collector state: %w", err)
	}
	return out, nil
}

type scanner interface{ Scan(dest ...any) error }

func scanState(r scanner) (State, error) {
	var (
		s                                                      State
		version, reason, detail, attempt, output, quiet, event sql.NullString
		since, created, malformed                              string
	)
	err := r.Scan(&s.Kind, &s.Detected, &version, &s.Status, &reason, &detail, &since,
		&created, &attempt, &output, &quiet, &event, &malformed)
	if errors.Is(err, sql.ErrNoRows) {
		return State{}, err
	}
	if err != nil {
		return State{}, fmt.Errorf("scan collector state: %w", err)
	}
	s.HarnessVersion, s.Reason, s.Detail = version.String, reason.String, detail.String
	s.StatusSince, s.CreatedAt = parseTime(since), parseTime(created)
	s.LastAttemptAt, s.LastOutputAt = parseTime(attempt.String), parseTime(output.String)
	s.QuietSince, s.LastEventAt = parseTime(quiet.String), parseTime(event.String)
	if err := json.Unmarshal([]byte(malformed), &s.Malformed); err != nil || s.Malformed == nil {
		s.Malformed = map[string]int64{}
	}
	return s, nil
}

// SaveState guarda el estado de un recolector.
func SaveState(ctx context.Context, db Execer, s State) error {
	malformed, err := json.Marshal(s.Malformed)
	if err != nil {
		return fmt.Errorf("encode malformed counters: %w", err)
	}
	_, err = db.ExecContext(ctx, `
		INSERT INTO collector_state (`+stateColumns+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (tool_kind) DO UPDATE SET
			detected = excluded.detected, harness_version = excluded.harness_version,
			status = excluded.status, reason = excluded.reason, detail = excluded.detail,
			status_since = excluded.status_since, last_attempt_at = excluded.last_attempt_at,
			last_output_at = excluded.last_output_at, quiet_since = excluded.quiet_since,
			last_event_at = excluded.last_event_at, malformed = excluded.malformed`,
		s.Kind, s.Detected, nullString(s.HarnessVersion), s.Status, nullString(s.Reason), nullString(s.Detail),
		formatTime(s.StatusSince), formatTime(s.CreatedAt), nullTime(s.LastAttemptAt), nullTime(s.LastOutputAt),
		nullTime(s.QuietSince), nullTime(s.LastEventAt), string(malformed))
	if err != nil {
		return fmt.Errorf("save collector state %s: %w", s.Kind, err)
	}
	return nil
}

// LoadCursor lee el cursor de un recolector y el suelo de fechas (since) con
// el que se creó. found es false si el recolector nunca ha guardado cursor.
func LoadCursor(ctx context.Context, db Querier, kind string) (cur Cursor, since time.Time, found bool, err error) {
	var raw, s string
	err = db.QueryRowContext(ctx, "SELECT cursor, since FROM collector_cursors WHERE tool_kind = ?", kind).Scan(&raw, &s)
	if errors.Is(err, sql.ErrNoRows) {
		return Cursor{}, time.Time{}, false, nil
	}
	if err != nil {
		return Cursor{}, time.Time{}, false, fmt.Errorf("read cursor %s: %w", kind, err)
	}
	if err := json.Unmarshal([]byte(raw), &cur); err != nil {
		return Cursor{}, time.Time{}, false, fmt.Errorf("decode cursor %s: %w", kind, err)
	}
	return cur, parseTime(s), true, nil
}

// SaveCursor guarda el cursor de un recolector.
func SaveCursor(ctx context.Context, db Execer, kind string, cur Cursor, since, now time.Time) error {
	raw, err := json.Marshal(cur)
	if err != nil {
		return fmt.Errorf("encode cursor %s: %w", kind, err)
	}
	_, err = db.ExecContext(ctx, `
		INSERT INTO collector_cursors (tool_kind, cursor, since, updated_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (tool_kind) DO UPDATE SET cursor = excluded.cursor, since = excluded.since, updated_at = excluded.updated_at`,
		kind, string(raw), formatTime(since), formatTime(now))
	if err != nil {
		return fmt.Errorf("save cursor %s: %w", kind, err)
	}
	return nil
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
// pasada aceptada del recolector: cursor a cero y lectura desde Since. Una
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
		r.ID, r.Kind, formatTime(r.Since), r.Local, formatTime(now), r.ID)
	if err != nil {
		return fmt.Errorf("record resync %s: %w", r.Kind, err)
	}
	return nil
}

// PendingResyncs devuelve las relecturas pendientes de un recolector.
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
		r.Since = parseTime(since)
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
			r.ID, r.Kind, formatTime(now)); err != nil {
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

func formatTime(t time.Time) string { return t.UTC().Format(time.RFC3339Nano) }

func nullTime(t time.Time) sql.NullString {
	if t.IsZero() {
		return sql.NullString{}
	}
	return sql.NullString{String: formatTime(t), Valid: true}
}

func nullString(s string) sql.NullString { return sql.NullString{String: s, Valid: s != ""} }

func parseTime(s string) time.Time {
	if s == "" {
		return time.Time{}
	}
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		return time.Time{}
	}
	return t
}
