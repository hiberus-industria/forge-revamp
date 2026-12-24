// Package queue es la cola local de envío (offline-first): tabla outbox de
// state.db, deduplicada por eventId, y dead_letter para los rechazados.
package queue

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/event"
)

// MaxBatch es el tamaño máximo de un lote de ingesta.
const MaxBatch = 500

// Queue es la cola persistente.
type Queue struct {
	db  *sql.DB
	now func() time.Time
}

// New crea la cola sobre una state.db ya migrada.
func New(db *sql.DB) *Queue { return &Queue{db: db, now: time.Now} }

// Item es un evento en la cola.
type Item struct {
	Seq     int64
	EventID string
	Payload json.RawMessage
}

// Enqueue añade eventos. Un eventId ya encolado solo se sustituye si trae un
// parserRev mayor (corrección de recolector, D56); si no, se ignora.
func (q *Queue) Enqueue(ctx context.Context, events []event.UsageEvent) (int, error) {
	tx, err := q.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("begin enqueue: %w", err)
	}
	n, err := q.EnqueueTx(ctx, tx, events)
	if err != nil {
		return 0, errors.Join(err, tx.Rollback())
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("commit enqueue: %w", err)
	}
	return n, nil
}

// EnqueueTx es Enqueue dentro de una transacción ajena: el ejecutor de
// recolectores encola y guarda el cursor a la vez (D104).
func (q *Queue) EnqueueTx(ctx context.Context, tx *sql.Tx, events []event.UsageEvent) (int, error) {
	stmt, err := tx.PrepareContext(ctx, `
		INSERT INTO outbox (event_id, parser_rev, payload, enqueued_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (event_id) DO UPDATE SET parser_rev = excluded.parser_rev, payload = excluded.payload
		WHERE excluded.parser_rev > outbox.parser_rev`)
	if err != nil {
		return 0, fmt.Errorf("prepare enqueue: %w", err)
	}
	defer func() { _ = stmt.Close() }()
	now := q.now().UTC().Format(time.RFC3339Nano)
	n := 0
	for i := range events {
		raw, err := json.Marshal(&events[i])
		if err != nil {
			return 0, fmt.Errorf("marshal event %s: %w", events[i].EventID, err)
		}
		res, err := stmt.ExecContext(ctx, events[i].EventID, events[i].ParserRev, raw, now)
		if err != nil {
			return 0, fmt.Errorf("enqueue %s: %w", events[i].EventID, err)
		}
		if k, _ := res.RowsAffected(); k > 0 {
			n++
		}
	}
	return n, nil
}

// Peek devuelve los primeros eventos de la cola, en orden de llegada.
func (q *Queue) Peek(ctx context.Context, limit int) ([]Item, error) {
	rows, err := q.db.QueryContext(ctx, "SELECT seq, event_id, payload FROM outbox ORDER BY seq LIMIT ?", limit)
	if err != nil {
		return nil, fmt.Errorf("read outbox: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []Item
	for rows.Next() {
		var it Item
		var payload []byte
		if err := rows.Scan(&it.Seq, &it.EventID, &payload); err != nil {
			return nil, fmt.Errorf("scan outbox: %w", err)
		}
		it.Payload = payload
		out = append(out, it)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate outbox: %w", err)
	}
	return out, nil
}

// DeadLetter es un evento apartado con su motivo.
type DeadLetter struct {
	Index  int // posición en el lote
	Reason string
	Detail string
}

// Settle cierra un lote enviado: borra de la cola todo el lote, pasa a
// dead_letter los rechazados (por posición) y quita de ahí los que el servidor
// ha aceptado (una corrección de algo apartado antes). Solo borra las filas tal como se
// leyeron (seq): un evento sustituido mientras tanto por un parserRev mayor
// conserva su nuevo seq y se envía en el siguiente lote.
func (q *Queue) Settle(ctx context.Context, batch []Item, dead []DeadLetter) error {
	tx, err := q.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin settle: %w", err)
	}
	now := q.now().UTC().Format(time.RFC3339Nano)
	rejected := make(map[int]bool, len(dead))
	for _, d := range dead {
		rejected[d.Index] = true
		if d.Index < 0 || d.Index >= len(batch) {
			continue // índice fuera del lote: el servidor no debería devolverlo
		}
		it := batch[d.Index]
		_, err := tx.ExecContext(ctx, `
			INSERT INTO dead_letter (event_id, payload, reason, detail, failed_at) VALUES (?, ?, ?, ?, ?)
			ON CONFLICT (event_id) DO UPDATE SET payload = excluded.payload, reason = excluded.reason,
				detail = excluded.detail, failed_at = excluded.failed_at`,
			it.EventID, []byte(it.Payload), d.Reason, nullable(d.Detail), now)
		if err != nil {
			return errors.Join(fmt.Errorf("dead-letter %s: %w", it.EventID, err), tx.Rollback())
		}
	}
	for i, it := range batch {
		if rejected[i] {
			continue
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM dead_letter WHERE event_id = ?", it.EventID); err != nil {
			return errors.Join(fmt.Errorf("clear dead letter %s: %w", it.EventID, err), tx.Rollback())
		}
	}
	if err := addSent(ctx, tx, batch, rejected); err != nil {
		return errors.Join(err, tx.Rollback())
	}
	if len(batch) > 0 {
		seqs := make([]any, len(batch))
		for i, it := range batch {
			seqs[i] = it.Seq
		}
		ph := strings.TrimSuffix(strings.Repeat("?,", len(seqs)), ",")
		if _, err := tx.ExecContext(ctx, "DELETE FROM outbox WHERE seq IN ("+ph+")", seqs...); err != nil {
			return errors.Join(fmt.Errorf("delete settled batch: %w", err), tx.Rollback())
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit settle: %w", err)
	}
	return nil
}

// sentPayload es lo que se suma de cada evento enviado.
type sentPayload struct {
	Tool struct {
		Kind string `json:"kind"`
	} `json:"tool"`
	Reported *struct {
		CostUSD *float64 `json:"costUsd"`
		Credits *float64 `json:"credits"`
	} `json:"reported"`
}

// addSent suma a sent_totals los eventos del lote que ya están en el
// servidor (todos menos los rechazados).
func addSent(ctx context.Context, tx *sql.Tx, batch []Item, rejected map[int]bool) error {
	totals := map[string]*SentTotal{}
	for i, it := range batch {
		if rejected[i] {
			continue
		}
		var p sentPayload
		if json.Unmarshal(it.Payload, &p) != nil || p.Tool.Kind == "" {
			continue // un payload ilegible no impide cerrar el lote
		}
		t := totals[p.Tool.Kind]
		if t == nil {
			t = &SentTotal{ToolKind: p.Tool.Kind}
			totals[p.Tool.Kind] = t
		}
		t.Events++
		if p.Reported != nil && p.Reported.CostUSD != nil {
			t.CostUSD += *p.Reported.CostUSD
		}
		if p.Reported != nil && p.Reported.Credits != nil {
			t.Credits += *p.Reported.Credits
		}
	}
	for _, t := range totals {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO sent_totals (tool_kind, events, cost_usd, credits) VALUES (?, ?, ?, ?)
			ON CONFLICT (tool_kind) DO UPDATE SET events = events + excluded.events,
				cost_usd = cost_usd + excluded.cost_usd, credits = credits + excluded.credits`,
			t.ToolKind, t.Events, t.CostUSD, t.Credits)
		if err != nil {
			return fmt.Errorf("add sent totals: %w", err)
		}
	}
	return nil
}

// SentTotal es lo enviado de una herramienta desde que existe el centro:
// consumos y el coste que informó el propio harness (sin valorar).
type SentTotal struct {
	ToolKind string
	Events   int64
	CostUSD  float64
	Credits  float64
}

// SentTotals lee lo enviado por herramienta, ordenado por tool.kind.
func SentTotals(ctx context.Context, db *sql.DB) ([]SentTotal, error) {
	rows, err := db.QueryContext(ctx, "SELECT tool_kind, events, cost_usd, credits FROM sent_totals ORDER BY tool_kind")
	if err != nil {
		return nil, fmt.Errorf("read sent totals: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []SentTotal
	for rows.Next() {
		var t SentTotal
		if err := rows.Scan(&t.ToolKind, &t.Events, &t.CostUSD, &t.Credits); err != nil {
			return nil, fmt.Errorf("scan sent totals: %w", err)
		}
		out = append(out, t)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate sent totals: %w", err)
	}
	return out, nil
}

// Stats resume la cola para status, doctor y métricas.
type Stats struct {
	Pending    int64
	DeadLetter int64
}

// Stats cuenta pendientes y apartados.
func (q *Queue) Stats(ctx context.Context) (Stats, error) {
	var s Stats
	err := q.db.QueryRowContext(ctx,
		"SELECT (SELECT COUNT(*) FROM outbox), (SELECT COUNT(*) FROM dead_letter)").Scan(&s.Pending, &s.DeadLetter)
	if err != nil {
		return Stats{}, fmt.Errorf("count queue: %w", err)
	}
	return s, nil
}

const (
	// rejectedWindow es cuánto se cuenta un rechazo en el heartbeat (D218).
	rejectedWindow = 30 * 24 * time.Hour
	// maxRejected es el tope del heartbeat (contracts/openapi.yaml).
	maxRejected = 200
)

// Rejected cuenta, por herramienta y motivo, lo que el servidor rechazó en los
// últimos 30 días, para el heartbeat. Los before_launch no son un fallo (D214).
func (q *Queue) Rejected(ctx context.Context) ([]api.RejectedUsage, error) {
	since := q.now().UTC().Add(-rejectedWindow).Format(time.RFC3339Nano)
	rows, err := q.db.QueryContext(ctx, `
		SELECT tool_kind, reason, COUNT(*) AS n FROM (
			SELECT reason, CASE WHEN json_valid(CAST(payload AS TEXT))
				THEN json_extract(CAST(payload AS TEXT), '$.tool.kind') END AS tool_kind
			FROM dead_letter WHERE failed_at >= ? AND reason <> 'before_launch')
		WHERE tool_kind IS NOT NULL
		GROUP BY tool_kind, reason ORDER BY n DESC, tool_kind, reason LIMIT ?`, since, maxRejected)
	if err != nil {
		return nil, fmt.Errorf("read rejected usage: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []api.RejectedUsage
	for rows.Next() {
		var r api.RejectedUsage
		if err := rows.Scan(&r.ToolKind, &r.Reason, &r.Count); err != nil {
			return nil, fmt.Errorf("scan rejected usage: %w", err)
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate rejected usage: %w", err)
	}
	return out, nil
}

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}
