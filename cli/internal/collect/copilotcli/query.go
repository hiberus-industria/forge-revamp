package copilotcli

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/translate"
)

// Columnas que tiene que haber (04 § Copilot CLI, Formato). Si faltan, el
// formato no se reconoce y el recolector se pausa (D104). Las demás que se
// leen son opcionales: sin ellas el campo queda a cero o nulo.
var (
	needUsage    = []string{"id", "session_id", "model", "input_tokens", "output_tokens", "total_nano_aiu", "created_at"}
	needSessions = []string{"id", "cwd"}
)

// firstUsageSchema es el primer schema_version con assistant_usage_events.
// Una BD anterior sin esa tabla es de una CLI que no guardaba el uso por
// llamada: no hay nada que leer, pero tampoco es un formato desconocido.
const firstUsageSchema = 6

// shape es la estructura de la BD: qué tablas y columnas tiene.
type shape struct {
	cols   map[string]map[string]bool
	empty  bool // sin ninguna tabla (la CLI aún no la ha inicializado)
	legacy bool // anterior al registro de uso (schema_version < 6, sin la tabla)
}

func readShape(ctx context.Context, db *sql.DB) (shape, error) {
	rows, err := db.QueryContext(ctx, `SELECT m.name, p.name FROM sqlite_master m, pragma_table_info(m.name) p
		WHERE m.type = 'table' AND m.name IN ('assistant_usage_events', 'sessions', 'schema_version')`)
	if err != nil {
		return shape{}, fmt.Errorf("read copilot db structure: %w", err)
	}
	defer func() { _ = rows.Close() }()
	sh := shape{cols: map[string]map[string]bool{}}
	for rows.Next() {
		var table, col string
		if err := rows.Scan(&table, &col); err != nil {
			return shape{}, fmt.Errorf("scan copilot db structure: %w", err)
		}
		if sh.cols[table] == nil {
			sh.cols[table] = map[string]bool{}
		}
		sh.cols[table][col] = true
	}
	if err := rows.Err(); err != nil {
		return shape{}, fmt.Errorf("iterate copilot db structure: %w", err)
	}
	var tables int
	if err := db.QueryRowContext(ctx, "SELECT count(*) FROM sqlite_master WHERE type = 'table'").Scan(&tables); err != nil {
		return shape{}, fmt.Errorf("count copilot tables: %w", err)
	}
	sh.empty = tables == 0
	if sh.cols["assistant_usage_events"] == nil && sh.cols["schema_version"]["version"] {
		var v sql.NullInt64
		if err := db.QueryRowContext(ctx, "SELECT max(version) FROM schema_version").Scan(&v); err != nil {
			return shape{}, fmt.Errorf("read copilot schema version: %w", err)
		}
		sh.legacy = v.Valid && v.Int64 < firstUsageSchema
	}
	return sh, nil
}

// check exige la estructura esperada; devuelve ErrFormat con lo que falta.
func (sh shape) check() error {
	var missing []string
	for table, cols := range map[string][]string{"assistant_usage_events": needUsage, "sessions": needSessions} {
		for _, c := range cols {
			if !sh.cols[table][c] {
				missing = append(missing, table+"."+c)
			}
		}
	}
	if len(missing) > 0 {
		slices.Sort(missing)
		return collect.FormatError("missing columns %s", strings.Join(missing, ", "))
	}
	return nil
}

// usageQuery construye la consulta con las columnas de la lista blanca que
// existen; las opcionales ausentes salen como NULL. Nunca token_details_json,
// sessions.summary ni tablas con texto (turns, checkpoints, search_index).
func usageQuery(sh shape) string {
	opt := func(table, alias, col string) string {
		if sh.cols[table][col] {
			return alias + "." + col
		}
		return "NULL"
	}
	u := func(col string) string { return opt("assistant_usage_events", "e", col) }
	return `SELECT e.id, e.session_id, e.model, e.input_tokens, e.output_tokens, ` +
		u("cache_read_tokens") + `, ` + u("cache_write_tokens") + `, ` + u("reasoning_tokens") + `, ` +
		`e.total_nano_aiu, ` + u("duration_ms") + `, ` + u("initiator") + `, ` + u("reasoning_effort") + `, ` +
		`e.created_at, s.cwd, ` + opt("sessions", "s", "branch") + `
FROM assistant_usage_events e LEFT JOIN sessions s ON s.id = e.session_id
WHERE e.id > ? ORDER BY e.id`
}

// row es una llamada leída: solo las columnas de la lista blanca. Ningún
// campo de contenido; un test falla si aparece uno.
type row struct {
	id         int64
	session    sql.NullString
	model      sql.NullString
	input      sql.NullInt64
	output     sql.NullInt64
	cacheRead  sql.NullInt64
	cacheWrite sql.NullInt64
	reasoning  sql.NullInt64
	nanoAIU    sql.NullInt64
	duration   sql.NullInt64
	initiator  sql.NullString
	effort     sql.NullString
	createdAt  sql.NullString
	cwd        sql.NullString
	branch     sql.NullString
	badField   bool // un valor de otro tipo en una columna leída
}

func (t *translator) query(db *sql.DB, sh shape, after int64) ([]row, error) {
	rows, err := db.QueryContext(t.ctx, usageQuery(sh), after)
	if err != nil {
		return nil, fmt.Errorf("query copilot usage: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []row
	for rows.Next() {
		var r row
		// id va primero: aunque falle otra columna, el cursor puede avanzar.
		if err := rows.Scan(&r.id, &r.session, &r.model, &r.input, &r.output, &r.cacheRead, &r.cacheWrite,
			&r.reasoning, &r.nanoAIU, &r.duration, &r.initiator, &r.effort, &r.createdAt, &r.cwd, &r.branch); err != nil {
			if r.id == 0 {
				return nil, fmt.Errorf("scan copilot usage id: %w", err)
			}
			r = row{id: r.id, badField: true}
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate copilot usage: %w", err)
	}
	return out, nil
}

// Motivos de descarte (sin valores).
const (
	malformedField      = "invalid_field"
	malformedModel      = "missing_model"
	malformedTokens     = "missing_tokens"
	malformedNanoAIU    = "missing_nano_aiu"
	malformedNegNanoAIU = "negative_nano_aiu"
	malformedCache      = "cache_exceeds_input"
	malformedReasoning  = "reasoning_exceeds_output"
	malformedTime       = "invalid_time"
	malformedSession    = "missing_session_id"
	malformedEventID    = "invalid_event_id"
	provider            = "github-copilot"
	nanoPerCredit       = 1e9 // 1 AIU = 1 crédito = 1e9 nano AIU (04 § Copilot CLI)
)

// translator acumula la pasada.
type translator struct {
	ctx   context.Context
	env   collect.Env
	batch collect.Batch
	// toolVersion es la de la CLI que detecta Detect: la BD no la guarda.
	toolVersion string
}

func (t *translator) malformed(reason string) {
	t.batch.Read++
	t.batch.AddMalformed(reason)
}

// translate pasa una fila a evento, o la cuenta como malformada. Las filas
// anteriores a since se saltan; las de coste 0 (modelos incluidos) no cuestan
// a Hiberus y se descartan sin contar (D58).
func (t *translator) translate(r *row, since time.Time) {
	if r.badField {
		t.malformed(malformedField)
		return
	}
	at, ok := parseTime(r.createdAt.String)
	if !ok {
		t.malformed(malformedTime)
		return
	}
	if at.Before(since) {
		return
	}
	if r.nanoAIU.Valid && r.nanoAIU.Int64 == 0 {
		return
	}
	if r.session.String == "" {
		t.malformed(malformedSession)
		return
	}
	id, err := event.ID(Kind, r.session.String, strconv.FormatInt(r.id, 10))
	if err != nil {
		t.malformed(malformedEventID)
		return
	}
	if r.model.String == "" {
		t.malformed(malformedModel)
		return
	}
	switch {
	case !r.nanoAIU.Valid:
		t.malformed(malformedNanoAIU)
		return
	case r.nanoAIU.Int64 < 0:
		t.malformed(malformedNegNanoAIU)
		return
	}
	tokens, reason := r.tokens()
	if reason != "" {
		t.malformed(reason)
		return
	}
	t.batch.Read++
	credits := float64(r.nanoAIU.Int64) / nanoPerCredit
	ev := event.UsageEvent{
		Schema:     event.SchemaVersion,
		EventID:    id,
		OccurredAt: at,
		DurationMs: r.durationMs(),
		Tool:       event.Tool{Kind: Kind, Version: nullable(t.toolVersion)},
		ParserRev:  ParserRev,
		Session:    event.Session{ExternalID: r.session.String},
		Provider:   event.Provider{Raw: provider},
		Model:      event.Model{Raw: r.model.String},
		Tokens:     tokens,
		Speed:      "standard",
		Reported:   event.Reported{Credits: &credits},
		Context:    t.context(r, at),
		Initiator:  initiator(r.initiator.String),
		Effort:     effort(r.effort.String),
	}
	t.batch.Events = append(t.batch.Events, ev)
}

// context: rama por reflog en el momento de la llamada (D66); si no sale,
// sessions.branch, que es la rama al empezar la sesión.
func (t *translator) context(r *row, at time.Time) event.Context {
	c := translate.ResolveContext(t.ctx, t.env.Machine(), r.cwd.String, "", at)
	if c.Branch == nil && r.cwd.String != "" && r.branch.String != "" && r.branch.String != "HEAD" {
		b := r.branch.String
		c.Branch = &b
	}
	return c
}

// tokens: input_tokens incluye la caché y output_tokens el razonamiento; el
// contrato los quiere disjuntos (04 § Copilot CLI, D111).
func (r *row) tokens() (event.Tokens, string) {
	if !r.input.Valid || !r.output.Valid {
		return event.Tokens{}, malformedTokens
	}
	in, out := r.input.Int64, r.output.Int64
	cr, cw, rs := r.cacheRead.Int64, r.cacheWrite.Int64, r.reasoning.Int64
	switch {
	case in < 0 || out < 0 || cr < 0 || cw < 0 || rs < 0:
		return event.Tokens{}, translate.MalformedNegativeTokens
	case in < cr+cw:
		return event.Tokens{}, malformedCache
	case out < rs:
		return event.Tokens{}, malformedReasoning
	}
	return event.Tokens{
		Input: int(in - cr - cw), Output: int(out - rs), Reasoning: int(rs),
		CacheRead: int(cr), CacheWrite5M: int(cw),
	}, ""
}

func (r *row) durationMs() event.UsageEventDurationMs {
	if !r.duration.Valid || r.duration.Int64 < 0 {
		return nil
	}
	d := int(r.duration.Int64)
	return &d
}

// parseTime lee created_at: ISO 8601 con Z de la CLI, o el
// "AAAA-MM-DD HH:MM:SS" de datetime('now') del valor por defecto (UTC).
func parseTime(s string) (time.Time, bool) {
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02 15:04:05", "2006-01-02 15:04:05.999"} {
		if at, err := time.Parse(layout, s); err == nil {
			return at.UTC(), true
		}
	}
	return time.Time{}, false
}

// initiator (D89): sub-agent → subagent; NULL (versiones antiguas) u otro
// valor → nulo.
func initiator(v string) *event.UsageEventInitiator {
	switch v {
	case "user", "agent", "compaction":
		return event.NewInitiator(v)
	case "sub-agent":
		return event.NewInitiator("subagent")
	}
	return nil
}

// effort normaliza reasoning_effort (D89); otro valor → nulo.
func effort(v string) *event.UsageEventEffort {
	switch v {
	case "low", "medium", "high", "max":
		return event.NewEffort(v)
	}
	return nil
}

func nullable(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}
