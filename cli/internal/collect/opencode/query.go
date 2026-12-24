package opencode

import (
	"context"
	"database/sql"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/translate"
)

// Columnas que tiene que haber (04 § opencode v2, Formato). Si faltan, el
// formato no se reconoce y el recolector se pausa (D104).
var (
	v2Message = []string{"id", "session_id", "type", "seq", "time_created", "time_updated", "data"}
	v2Session = []string{"id", "directory", "parent_id", "version"}
	v1Message = []string{"id", "session_id", "time_created", "time_updated", "data"}
	v1Session = []string{"id", "directory", "parent_id", "version"}
)

// shape es la estructura de una BD: qué tablas y columnas tiene.
type shape struct {
	cols  map[string]map[string]bool
	empty bool // sin ninguna tabla (opencode aún no la ha inicializado)
	v2    bool // existe session_v2
	v1    bool // existe session (y no session_v2)
}

func readShape(ctx context.Context, db *sql.DB) (shape, error) {
	rows, err := db.QueryContext(ctx, `SELECT m.name, p.name FROM sqlite_master m, pragma_table_info(m.name) p
		WHERE m.type = 'table' AND m.name IN ('session_v2', 'session_message', 'session', 'message')`)
	if err != nil {
		return shape{}, fmt.Errorf("read opencode db structure: %w", err)
	}
	defer func() { _ = rows.Close() }()
	sh := shape{cols: map[string]map[string]bool{}}
	for rows.Next() {
		var table, col string
		if err := rows.Scan(&table, &col); err != nil {
			return shape{}, fmt.Errorf("scan opencode db structure: %w", err)
		}
		if sh.cols[table] == nil {
			sh.cols[table] = map[string]bool{}
		}
		sh.cols[table][col] = true
	}
	if err := rows.Err(); err != nil {
		return shape{}, fmt.Errorf("iterate opencode db structure: %w", err)
	}
	var tables int
	if err := db.QueryRowContext(ctx, "SELECT count(*) FROM sqlite_master WHERE type = 'table'").Scan(&tables); err != nil {
		return shape{}, fmt.Errorf("count opencode tables: %w", err)
	}
	sh.empty = tables == 0
	sh.v2 = sh.cols["session_v2"] != nil
	sh.v1 = !sh.v2 && sh.cols["session"] != nil
	return sh, nil
}

// check exige la estructura esperada; devuelve ErrFormat con lo que falta.
func (sh shape) check() error {
	need := map[string][]string{"session_v2": v2Session, "session_message": v2Message}
	if !sh.v2 {
		if !sh.v1 {
			return collect.FormatError("missing tables session_v2 and session")
		}
		need = map[string][]string{"session": v1Session, "message": v1Message}
	}
	var missing []string
	for table, cols := range need {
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

// row es una llamada leída: solo las rutas de la lista blanca. Ningún campo
// de contenido ($.content, $.summary de la compactación, $.text, $.error…);
// un test falla si aparece uno.
type row struct {
	id, session   string
	compaction    bool
	created       int64 // time_created (ms)
	updated       int64 // time_updated (ms)
	provider      sql.NullString
	model         sql.NullString
	variant       sql.NullString
	hasTokens     bool
	input, output sql.NullInt64
	reasoning     sql.NullInt64
	cacheRead     sql.NullInt64
	cacheWrite    sql.NullInt64
	cost          sql.NullFloat64
	startedAt     sql.NullInt64 // $.time.created (ms)
	completedAt   sql.NullInt64 // $.time.completed (ms); nulo en compaction
	directory     sql.NullString
	parent        sql.NullString
	version       sql.NullString
	prevType      sql.NullString // fila anterior que cuenta para el initiator
	badNumber     bool           // un número con decimales donde va un entero
}

// v2Query lee las llamadas completadas de v2. prev es el tipo de la fila
// anterior de la sesión entre user, synthetic, assistant y compaction (las
// de estado, como idle o agent-switched, no cuentan): una llamada tras una
// fila user abre turno (D89); tras synthetic, no (D113). Una fila user con
// $.metadata.automation la escribe una automatización de opencode, no la
// persona: sale como 'automation' (solo se mira el tipo JSON, no el valor).
const v2Query = `
SELECT m.id, m.session_id, m.type = 'compaction', m.time_created, m.time_updated,
  json_extract(m.data, '$.model.providerID'), json_extract(m.data, '$.model.id'), json_extract(m.data, '$.model.variant'),
  json_type(m.data, '$.tokens') IS NOT NULL,
  json_extract(m.data, '$.tokens.input'), json_extract(m.data, '$.tokens.output'),
  json_extract(m.data, '$.tokens.reasoning'),
  json_extract(m.data, '$.tokens.cache.read'), json_extract(m.data, '$.tokens.cache.write'),
  json_extract(m.data, '$.cost'),
  json_extract(m.data, '$.time.created'), json_extract(m.data, '$.time.completed'),
  s.directory, s.parent_id, s.version,
  (SELECT CASE WHEN p.type = 'user' AND json_type(p.data, '$.metadata.automation') IS NOT NULL
      THEN 'automation' ELSE p.type END
    FROM session_message p
    WHERE p.session_id = m.session_id AND p.seq < m.seq
      AND p.type IN ('user', 'synthetic', 'assistant', 'compaction')
    ORDER BY p.seq DESC LIMIT 1)
FROM session_message m JOIN session_v2 s ON s.id = m.session_id
WHERE m.type IN ('assistant', 'compaction') AND m.time_created >= ?
  AND (json_extract(m.data, '$.time.completed') IS NOT NULL
       OR json_extract(m.data, '$.status') IN ('completed', 'failed'))
ORDER BY m.time_updated, m.id`

// v1Query lee las llamadas completadas de una BD solo v1. La compactación de
// v1 es un assistant con $.summary = true (solo se mira su tipo JSON, nunca
// el valor: en las filas user es el resumen) o modo compaction; prev es el
// rol del mensaje anterior de la sesión.
const v1Query = `
SELECT m.id, m.session_id,
  coalesce(json_type(m.data, '$.summary') = 'true' OR json_extract(m.data, '$.mode') = 'compaction', 0),
  m.time_created, m.time_updated,
  json_extract(m.data, '$.providerID'), json_extract(m.data, '$.modelID'), json_extract(m.data, '$.variant'),
  json_type(m.data, '$.tokens') IS NOT NULL,
  json_extract(m.data, '$.tokens.input'), json_extract(m.data, '$.tokens.output'),
  json_extract(m.data, '$.tokens.reasoning'),
  json_extract(m.data, '$.tokens.cache.read'), json_extract(m.data, '$.tokens.cache.write'),
  json_extract(m.data, '$.cost'),
  json_extract(m.data, '$.time.created'), json_extract(m.data, '$.time.completed'),
  coalesce(nullif(json_extract(m.data, '$.path.cwd'), ''), s.directory), s.parent_id, s.version,
  (SELECT json_extract(p.data, '$.role') FROM message p
    WHERE p.session_id = m.session_id AND (p.time_created, p.id) < (m.time_created, m.id)
    ORDER BY p.time_created DESC, p.id DESC LIMIT 1)
FROM message m JOIN session s ON s.id = m.session_id
WHERE json_extract(m.data, '$.role') = 'assistant' AND m.time_created >= ?
  AND json_extract(m.data, '$.time.completed') IS NOT NULL
ORDER BY m.time_updated, m.id`

func (t *translator) query(db *sql.DB, sh shape, from time.Time) ([]row, error) {
	q := v1Query
	if sh.v2 {
		q = v2Query
	}
	rows, err := db.QueryContext(t.ctx, q, from.UnixMilli())
	if err != nil {
		return nil, fmt.Errorf("query opencode messages: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []row
	for rows.Next() {
		var r row
		var input, output, reasoning, cacheRead, cacheWrite, startedAt, completedAt sql.NullFloat64
		var provider, model, variant sql.NullString
		err := rows.Scan(&r.id, &r.session, &r.compaction, &r.created, &r.updated,
			&provider, &model, &variant, &r.hasTokens,
			&input, &output, &reasoning, &cacheRead, &cacheWrite, &r.cost,
			&startedAt, &completedAt, &r.directory, &r.parent, &r.version, &r.prevType)
		if err != nil {
			// Un valor de otro tipo en una ruta de la lista blanca: la fila no
			// se puede leer. Se cuenta como malformada y se sigue.
			t.malformed(malformedField)
			continue
		}
		r.provider, r.model, r.variant = provider, model, variant
		ints := []*sql.NullInt64{&r.input, &r.output, &r.reasoning, &r.cacheRead, &r.cacheWrite, &r.startedAt, &r.completedAt}
		for i, f := range []sql.NullFloat64{input, output, reasoning, cacheRead, cacheWrite, startedAt, completedAt} {
			*ints[i], r.badNumber = toInt(f, r.badNumber)
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate opencode messages: %w", err)
	}
	return out, nil
}

// toInt pasa un número JSON a entero; con decimales marca la fila como
// malformada.
func toInt(f sql.NullFloat64, bad bool) (sql.NullInt64, bool) {
	if !f.Valid {
		return sql.NullInt64{}, bad
	}
	if f.Float64 != math.Trunc(f.Float64) {
		return sql.NullInt64{}, true
	}
	return sql.NullInt64{Int64: int64(f.Float64), Valid: true}, bad
}

// Motivos de descarte (sin valores).
const (
	malformedField     = "invalid_field"
	malformedModel     = "missing_model"
	malformedTokens    = "missing_tokens"
	malformedTime      = "missing_time"
	malformedSession   = "missing_session_id"
	malformedEventID   = "invalid_event_id"
	providerCopilot    = "github-copilot"
	creditsPerUSD      = 100 // D101: créditos = coste × 100
	initiatorUser      = "user"
	initiatorAgent     = "agent"
	initiatorSubagent  = "subagent"
	initiatorCompacted = "compaction"
)

// translator acumula la pasada.
type translator struct {
	ctx   context.Context
	env   collect.Env
	batch collect.Batch
}

func (t *translator) malformed(reason string) {
	t.batch.Read++
	t.batch.AddMalformed(reason)
}

// translate pasa una fila a evento, o la cuenta como malformada. Una llamada
// sin tokens ni coste (error del proveedor, abortada antes de responder) no
// es un consumo: se ignora sin contarla.
func (t *translator) translate(r *row) {
	if !r.hasTokens && !r.cost.Valid {
		return
	}
	id, err := event.ID(Kind, r.id)
	if err != nil {
		t.malformed(malformedEventID)
		return
	}
	if r.session == "" {
		t.malformed(malformedSession)
		return
	}
	if r.provider.String == "" || r.model.String == "" {
		t.malformed(malformedModel)
		return
	}
	if r.badNumber {
		t.malformed(malformedField)
		return
	}
	tokens, ok := r.tokens()
	if !ok {
		t.malformed(malformedTokens)
		return
	}
	at, ok := r.occurredAt()
	if !ok {
		t.malformed(malformedTime)
		return
	}
	t.batch.Read++
	ev := event.UsageEvent{
		Schema:     event.SchemaVersion,
		EventID:    id,
		OccurredAt: at,
		DurationMs: r.duration(),
		Tool:       event.Tool{Kind: Kind, Version: nullable(r.version.String)},
		ParserRev:  ParserRev,
		Session:    event.Session{ExternalID: r.session, ParentExternalID: nullable(r.parent.String)},
		Provider:   event.Provider{Raw: r.provider.String},
		Model:      event.Model{Raw: r.model.String},
		Tokens:     tokens,
		Speed:      "standard",
		Reported:   r.reported(),
		Context:    translate.ResolveContext(t.ctx, t.env.Machine(), r.directory.String, "", at),
		Initiator:  event.NewInitiator(r.initiator()),
		Effort:     effort(r.variant.String),
	}
	t.batch.Events = append(t.batch.Events, ev)
}

// tokens: $.tokens.output ya viene sin el razonamiento (D111, sonda).
func (r *row) tokens() (event.Tokens, bool) {
	if !r.input.Valid || !r.output.Valid {
		return event.Tokens{}, false
	}
	return event.Tokens{
		Input: int(r.input.Int64), Output: int(r.output.Int64), Reasoning: int(r.reasoning.Int64),
		CacheRead: int(r.cacheRead.Int64), CacheWrite5M: int(r.cacheWrite.Int64),
	}, true
}

// occurredAt es el fin de la llamada; la compactación no guarda
// $.time.completed y usa su inicio ($.time.created), que no cambia si la fila
// se reescribe.
func (r *row) occurredAt() (time.Time, bool) {
	ms := r.completedAt
	if !ms.Valid {
		ms = r.startedAt
	}
	if !ms.Valid || ms.Int64 <= 0 {
		return time.Time{}, false
	}
	return time.UnixMilli(ms.Int64).UTC(), true
}

func (r *row) duration() event.UsageEventDurationMs {
	if !r.startedAt.Valid || !r.completedAt.Valid || r.completedAt.Int64 < r.startedAt.Int64 {
		return nil
	}
	d := int(r.completedAt.Int64 - r.startedAt.Int64)
	return &d
}

// reported: el coste tal cual, también 0 (el servidor decide, D29). Con
// github-copilot y coste > 0, además créditos = coste × 100; con 0, sin
// créditos: los calcula el servidor por tokens (D101).
func (r *row) reported() event.Reported {
	if !r.cost.Valid {
		return event.Reported{}
	}
	cost := r.cost.Float64
	out := event.Reported{CostUSD: &cost}
	if r.provider.String == providerCopilot && cost > 0 {
		credits := cost * creditsPerUSD
		out.Credits = &credits
	}
	return out
}

// initiator (D89): compactación; subagente si la sesión tiene padre (sus
// filas user las escribe el agente que lo lanza); user si la fila anterior es
// un mensaje de la persona; si no, agent (también tras un aviso synthetic,
// D113, o tras el mensaje de una automatización).
func (r *row) initiator() string {
	switch {
	case r.compaction:
		return initiatorCompacted
	case r.parent.String != "":
		return initiatorSubagent
	case r.prevType.String == "user":
		return initiatorUser
	}
	return initiatorAgent
}

// effort normaliza $.model.variant (D89); default u otro valor → nulo.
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
