package translate

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/journal"
)

// Tablas de state.db (08-cli.md § Centro Forge): cursors, waiting_calls y
// session_folders.

// folderLife es lo que se recuerda una carpeta: lo mismo que el diario.
const folderLife = journal.Keep * 24 * time.Hour

// stamp escribe una hora de ancho fijo: SQLite las compara como texto.
func stamp(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000000000Z") }

func unstamp(s string) time.Time {
	t, _ := time.Parse(time.RFC3339Nano, s)
	return t
}

// loadCursor lee la posición y el estado de una fuente; false si aún no tiene. Los deja
// en position y state, que se leen en JSON.
func loadCursor(ctx context.Context, db collect.Querier, source string, position, state any) (bool, error) {
	var p, s string
	err := db.QueryRowContext(ctx, "SELECT position, state FROM cursors WHERE source = ?", source).Scan(&p, &s)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("read cursor %s: %w", source, err)
	}
	if err := errors.Join(json.Unmarshal([]byte(p), position), json.Unmarshal([]byte(s), state)); err != nil {
		return false, fmt.Errorf("decode cursor %s: %w", source, err)
	}
	return true, nil
}

func saveCursor(ctx context.Context, db collect.Execer, source string, position, state any, now time.Time) error {
	p, perr := json.Marshal(position)
	s, serr := json.Marshal(state)
	if err := errors.Join(perr, serr); err != nil {
		return fmt.Errorf("encode cursor %s: %w", source, err)
	}
	_, err := db.ExecContext(ctx, `
		INSERT INTO cursors (source, position, state, updated_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (source) DO UPDATE SET position = excluded.position, state = excluded.state, updated_at = excluded.updated_at`,
		source, string(p), string(s), stamp(now))
	if err != nil {
		return fmt.Errorf("save cursor %s: %w", source, err)
	}
	return nil
}

func deleteCursor(ctx context.Context, db collect.Execer, source string) error {
	if _, err := db.ExecContext(ctx, "DELETE FROM cursors WHERE source = ?", source); err != nil {
		return fmt.Errorf("delete cursor %s: %w", source, err)
	}
	return nil
}

// loadFolders lee las carpetas de una sesión.
func loadFolders(ctx context.Context, db collect.Querier, source, session string) (out []Folder, err error) {
	rows, err := db.QueryContext(ctx, `
		SELECT agent_id, at, until, path, repo, branch FROM session_folders
		WHERE source = ? AND session_id = ? ORDER BY at`, source, session)
	if err != nil {
		return nil, fmt.Errorf("read session folders: %w", err)
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	for rows.Next() {
		f := Folder{Session: session}
		var at string
		var until, path, repo, branch sql.NullString
		if err := rows.Scan(&f.Agent, &at, &until, &path, &repo, &branch); err != nil {
			return nil, fmt.Errorf("scan session folder: %w", err)
		}
		f.At, f.Until, f.Path, f.Repo, f.Branch = unstamp(at), unstamp(until.String), path.String, repo.String, branch.String
		out = append(out, f)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate session folders: %w", err)
	}
	return out, nil
}

// saveFolders guarda carpetas y despierta a las llamadas de sus sesiones.
func saveFolders(ctx context.Context, tx *sql.Tx, source string, folders []Folder, now time.Time) error {
	sessions := map[string]bool{}
	for _, f := range folders {
		until := ""
		if !f.Until.IsZero() {
			until = stamp(f.Until)
		}
		_, err := tx.ExecContext(ctx, `
			INSERT INTO session_folders (source, session_id, agent_id, at, until, path, repo, branch) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (source, session_id, agent_id, at) DO UPDATE SET until = excluded.until, path = excluded.path,
				repo = excluded.repo, branch = excluded.branch`,
			source, f.Session, f.Agent, stamp(f.At), optional(until), optional(f.Path), optional(f.Repo), optional(f.Branch))
		if err != nil {
			return fmt.Errorf("save session folder: %w", err)
		}
		sessions[f.Session] = true
	}
	for s := range sessions {
		_, err := tx.ExecContext(ctx, "UPDATE waiting_calls SET again_at = ? WHERE source = ? AND session_id = ? AND again_at > ?",
			stamp(now), source, s, stamp(now))
		if err != nil {
			return fmt.Errorf("wake waiting calls: %w", err)
		}
	}
	return nil
}

func pruneFolders(ctx context.Context, db collect.Execer, source string, now time.Time) error {
	_, err := db.ExecContext(ctx, "DELETE FROM session_folders WHERE source = ? AND at < ?", source, stamp(now.Add(-folderLife)))
	if err != nil {
		return fmt.Errorf("prune session folders: %w", err)
	}
	return nil
}

// waiting es una llamada que espera.
type waiting struct {
	eventID string
	kind    string
	session string
	seen    time.Time
	again   time.Time
	line    journal.Line
}

// saveWaiting apunta una llamada que espera. Si ya estaba, conserva desde cuándo y, si
// tocaba mirarla antes, también eso.
func saveWaiting(ctx context.Context, tx *sql.Tx, source string, w waiting) error {
	line, err := json.Marshal(w.line)
	if err != nil {
		return fmt.Errorf("encode waiting call: %w", err)
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO waiting_calls (event_id, source, tool_kind, session_id, seen_at, again_at, line) VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (event_id) DO UPDATE SET again_at = min(again_at, excluded.again_at)`,
		w.eventID, source, w.kind, w.session, stamp(w.seen), stamp(w.again), line)
	if err != nil {
		return fmt.Errorf("save waiting call: %w", err)
	}
	return nil
}

// postpone deja para más tarde una llamada que se acaba de mirar.
func postpone(ctx context.Context, tx *sql.Tx, w waiting) error {
	if _, err := tx.ExecContext(ctx, "UPDATE waiting_calls SET again_at = ? WHERE event_id = ?", stamp(w.again), w.eventID); err != nil {
		return fmt.Errorf("postpone waiting call: %w", err)
	}
	return nil
}

func deleteWaiting(ctx context.Context, tx *sql.Tx, eventID string) error {
	if _, err := tx.ExecContext(ctx, "DELETE FROM waiting_calls WHERE event_id = ?", eventID); err != nil {
		return fmt.Errorf("delete waiting call: %w", err)
	}
	return nil
}

// dueWaiting son las llamadas que toca volver a mirar.
func dueWaiting(ctx context.Context, db collect.Querier, source string, now time.Time, limit int) (out []waiting, err error) {
	rows, err := db.QueryContext(ctx, `
		SELECT event_id, tool_kind, session_id, seen_at, line FROM waiting_calls
		WHERE source = ? AND again_at <= ? ORDER BY again_at, event_id LIMIT ?`, source, stamp(now), limit)
	if err != nil {
		return nil, fmt.Errorf("read waiting calls: %w", err)
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	for rows.Next() {
		var w waiting
		var seen string
		var line []byte
		if err := rows.Scan(&w.eventID, &w.kind, &w.session, &seen, &line); err != nil {
			return nil, fmt.Errorf("scan waiting call: %w", err)
		}
		if w.line, err = journal.Decode(line); err != nil {
			return nil, err
		}
		w.seen = unstamp(seen)
		out = append(out, w)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate waiting calls: %w", err)
	}
	return out, nil
}

// countWaiting cuenta las llamadas que esperan, por tool.kind.
func countWaiting(ctx context.Context, db collect.Querier, source string) (out map[string]int, err error) {
	rows, err := db.QueryContext(ctx, "SELECT tool_kind, COUNT(*) FROM waiting_calls WHERE source = ? GROUP BY tool_kind", source)
	if err != nil {
		return nil, fmt.Errorf("count waiting calls: %w", err)
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	out = map[string]int{}
	for rows.Next() {
		var kind string
		var n int
		if err := rows.Scan(&kind, &n); err != nil {
			return nil, fmt.Errorf("scan waiting calls: %w", err)
		}
		out[kind] = n
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate waiting calls: %w", err)
	}
	return out, nil
}
