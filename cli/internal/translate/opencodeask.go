package translate

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/opencode"
	"github.com/hiberus-industria/forge/cli/internal/journal"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

// sessionAPI es lo que se le pregunta al servicio de opencode. Cada pregunta lanza un
// binario de 275 MB: solo se hacen con algo pendiente, y todas juntas en la pasada.
type sessionAPI interface {
	Running(ctx context.Context) (opencode.Conn, bool, error)
	Active(ctx context.Context, c opencode.Conn) (map[string]bool, error)
	Session(ctx context.Context, c opencode.Conn, id string) (opencode.Session, error)
}

// Atributos de una respuesta del servicio en el diario (journal.Session). Las medidas
// van en las unidades del contrato.
const (
	answerSession    = "session"
	answerFolder     = "cwd"
	answerParent     = "parent"
	answerCreated    = "created"
	answerProvider   = "provider"
	answerModel      = "model"
	answerEffort     = "effort"
	answerInput      = "input"
	answerOutput     = "output"
	answerCacheRead  = "cache_read"
	answerCacheWrite = "cache_write"
	answerCost       = "cost_usd"
	// answerIdle: la sesión estaba libre, y el total es el de las llamadas ya acabadas.
	answerIdle = "idle"
	// answerSince: cuándo empezó la última llamada suya que espera su carpeta, si la hay.
	answerSince = "since"
	// answerGone: opencode ya no conoce la sesión.
	answerGone = "gone"
)

// askBudget es lo que se dedica a preguntar en una pasada: lo que falte, en la siguiente.
// Los tests lo acortan.
var askBudget = 20 * time.Second

// idleMargin es la precisión de las horas de opencode.
const idleMargin = time.Millisecond

// ActivatedKey es el ajuste con la hora (RFC 3339) en que Forge activó la telemetría de una
// herramienta por última vez. La escribe quien la activa (internal/activation), y de ella
// sale la línea base de opencode.
func ActivatedKey(kind string) string { return "activated_at." + kind }

func activatedAt(ctx context.Context, db *sql.DB) (time.Time, error) {
	v, err := statedb.Get(ctx, db, ActivatedKey(opencodeKind))
	if errors.Is(err, statedb.ErrNotFound) {
		return time.Time{}, nil
	}
	return unstamp(v), err
}

// Import pregunta por las sesiones que tienen algo pendiente y deja lo que contesta en
// el diario. Con el servicio parado no hace nada: se espera.
func (t *opencodeTranslator) Import(ctx context.Context, e Env) error {
	var err error
	if t.activated, err = activatedAt(ctx, e.DB); err != nil {
		return err
	}
	t.ready = true
	pending, err := pendingSessions(ctx, e.DB, t.activated)
	if err != nil || len(pending) == 0 {
		return err
	}
	conn, running, err := t.api.Running(ctx) // también si falta su binario: que conste en el log
	if err != nil || !running {
		return err
	}
	before, err := t.api.Active(ctx, conn)
	if err != nil {
		return err
	}
	lines, err := t.ask(ctx, conn, pending, before)
	if len(lines) == 0 {
		return err
	}
	// Una sesión que ha empezado a responder mientras tanto puede haber gastado algo que
	// el total ya cuenta y su span aún no.
	after, aerr := t.api.Active(ctx, conn)
	for _, l := range lines {
		if aerr != nil || after[sessionOf(l)] {
			l.Attrs[answerIdle] = false
		}
	}
	return errors.Join(err, aerr, e.Journal.Append(lines))
}

func (t *opencodeTranslator) ask(ctx context.Context, conn opencode.Conn, pending []pendingSession, active map[string]bool) ([]journal.Line, error) {
	ctx, cancel := context.WithTimeout(ctx, askBudget)
	defer cancel()
	var out []journal.Line
	var errs error
	for _, p := range pending {
		if ctx.Err() != nil {
			break
		}
		if active[p.id] && p.since == "" { // el total no serviría
			continue
		}
		at := t.now().UTC()
		s, err := t.api.Session(ctx, conn, p.id)
		if errors.Is(err, opencode.ErrNoSession) {
			out = append(out, answer(p.id, at, map[string]any{answerGone: true}))
			continue
		}
		if err != nil { // que una no deje a las demás sin preguntar
			errs = errors.Join(errs, err)
			continue
		}
		idle := !active[p.id] && !s.Busy.After(s.Idle) && at.Sub(s.Idle) >= idleMargin
		a := answerOf(s, idle)
		a[answerSince] = p.since
		out = append(out, answer(p.id, at, a))
	}
	return out, errs
}

func answer(session string, at time.Time, attrs map[string]any) journal.Line {
	attrs[answerSession] = session
	return journal.Line{Kind: journal.Session, Source: opencodeKind, Name: "session.get", Start: at, Attrs: attrs}
}

// answerOf pasa los tokens a las unidades del contrato: el razonamiento va dentro de la
// salida. La entrada ya viene sin la caché.
func answerOf(s opencode.Session, idle bool) map[string]any {
	n := func(v int) json.Number { return json.Number(strconv.Itoa(v)) }
	return map[string]any{
		answerFolder: s.Directory, answerParent: s.Parent, answerCreated: stamp(s.Created),
		answerProvider: s.Provider, answerModel: s.Model, answerEffort: s.Variant,
		answerInput: n(s.Tokens.Input), answerOutput: n(s.Tokens.Output + s.Tokens.Reasoning),
		answerCacheRead: n(s.Tokens.Cache.Read), answerCacheWrite: n(s.Tokens.Cache.Write),
		answerCost: json.Number(strconv.FormatFloat(s.Cost, 'g', -1, 64)), answerIdle: idle,
	}
}

type pendingSession struct {
	id string
	// since es cuándo empezó la última de sus llamadas que esperan su carpeta. Vacía, no
	// tiene ninguna. Para darles su carpeta no hace falta que la sesión esté libre.
	since string
}

// pendingSessions son las sesiones por las que hay que preguntar: con llamadas que
// esperan su carpeta, con compactaciones que esperan su gasto o sin su línea base. No las
// que ya tienen una respuesta esperando a que se reste.
func pendingSessions(ctx context.Context, db *sql.DB, activated time.Time) (out []pendingSession, err error) {
	since := ""
	if !activated.IsZero() {
		since = stamp(activated)
	}
	rows, err := db.QueryContext(ctx, `
		WITH waiting AS (
			SELECT session_id, json_extract(CAST(line AS TEXT), '$.kind') AS kind,
				COALESCE(json_extract(CAST(line AS TEXT), '$.start'), json_extract(CAST(line AS TEXT), '$.end')) AS start
			FROM waiting_calls WHERE source = ?1
		)
		SELECT session_id, COALESCE(MAX(since), '') FROM (
			SELECT session_id, CASE WHEN kind = ?2 THEN strftime('%Y-%m-%dT%H:%M:%fZ', start) END AS since FROM waiting
			UNION ALL
			SELECT session_id, NULL FROM session_totals AS t
			WHERE CASE WHEN ?4 = '' THEN baseline_at IS NULL ELSE created_at < ?4 AND COALESCE(baseline_at, '') < ?4 END
				AND EXISTS (SELECT 1 FROM session_calls AS c WHERE c.session_id = t.session_id AND c.occurred_at >= ?4)
		) GROUP BY session_id HAVING session_id NOT IN (SELECT session_id FROM waiting WHERE kind = ?3) ORDER BY 2 = '', 1`,
		opencodeKind, string(journal.Call), string(journal.Session), since)
	if err != nil {
		return nil, fmt.Errorf("read pending opencode sessions: %w", err)
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	for rows.Next() {
		var p pendingSession
		if err := rows.Scan(&p.id, &p.since); err != nil {
			return nil, fmt.Errorf("scan pending opencode session: %w", err)
		}
		out = append(out, p)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate pending opencode sessions: %w", err)
	}
	return out, nil
}
