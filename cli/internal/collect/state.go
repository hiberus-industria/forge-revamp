package collect

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/translate"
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

const stateColumns = `tool_kind, detected, harness_version, status, reason, detail, status_since,
	created_at, last_attempt_at, last_output_at, quiet_since, last_event_at, malformed`

// LoadState lee el estado de un recolector; si no existe, devuelve uno nuevo
// (ok, creado en now) sin guardarlo.
func LoadState(ctx context.Context, db translate.Querier, kind string, now time.Time) (State, error) {
	row := db.QueryRowContext(ctx, "SELECT "+stateColumns+" FROM collector_state WHERE tool_kind = ?", kind)
	s, err := scanState(row)
	if errors.Is(err, sql.ErrNoRows) {
		return State{Kind: kind, Status: StatusOK, StatusSince: now.UTC(), CreatedAt: now.UTC(), Malformed: map[string]int64{}}, nil
	}
	return s, err
}

// ListStates lee el estado de todos los recolectores que han pasado alguna vez.
func ListStates(ctx context.Context, db translate.Querier) ([]State, error) {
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
func SaveState(ctx context.Context, db translate.Execer, s State) error {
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
func LoadCursor(ctx context.Context, db translate.Querier, kind string) (cur Cursor, since time.Time, found bool, err error) {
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
func SaveCursor(ctx context.Context, db translate.Execer, kind string, cur Cursor, since, now time.Time) error {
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
