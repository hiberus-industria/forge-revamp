package translate

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/journal"
)

// Las compactaciones de opencode no traen sus tokens: su gasto es el total de la sesión
// menos lo ya contado (04-acl.md § opencode). La cuenta de cada sesión está en
// session_totals, y lo contado, uso a uso, en session_calls: una señal repetida no suma.

// settleAfter es lo que se espera entre preguntar el total y restar: las llamadas
// acabadas antes de preguntar tienen que haber llegado al diario.
const settleAfter = 30 * time.Second

// spend es lo que gasta un uso o una sesión, en las unidades del contrato.
type spend struct {
	input, output, cacheRead, cacheWrite int
	cost                                 float64
}

func spendOf(e event.UsageEvent) spend {
	s := spend{input: e.Tokens.Input, output: e.Tokens.Output, cacheRead: e.Tokens.CacheRead, cacheWrite: e.Tokens.CacheWrite5M}
	if e.Reported.CostUSD != nil {
		s.cost = *e.Reported.CostUSD
	}
	return s
}

func (s spend) plus(o spend) spend {
	return spend{s.input + o.input, s.output + o.output, s.cacheRead + o.cacheRead, s.cacheWrite + o.cacheWrite, s.cost + o.cost}
}

// minus redondea el coste a 1e-9 $: sumas iguales en otro orden no dan justo lo mismo. Y un
// resto de 1e-9 es cero: lo deja haber redondeado otro que acababa en la mitad.
func (s spend) minus(o spend) spend {
	nanos := math.Round((s.cost - o.cost) * 1e9)
	if math.Abs(nanos) <= 1 {
		nanos = 0
	}
	return spend{s.input - o.input, s.output - o.output, s.cacheRead - o.cacheRead, s.cacheWrite - o.cacheWrite, nanos / 1e9}
}

// settlement es a dónde va lo que queda sin contar de una sesión.
type settlement int

const (
	// nothingLeft: todo está contado.
	nothingLeft settlement = iota
	// toBaseline: es anterior a Forge. No es un uso.
	toBaseline
	// toCompaction: lo gastó la última compactación.
	toCompaction
	// belowCounted: opencode dice menos de lo contado. No es un uso.
	belowCounted
)

// settle resta de lo que ha gastado una sesión, según opencode, lo que Forge ya ha
// contado de ella hasta ese momento.
func settle(total, counted spend, needsBaseline bool) (rest spend, to settlement) {
	rest = total.minus(counted)
	switch {
	case min(rest.input, rest.output, rest.cacheRead, rest.cacheWrite) < 0 || rest.cost < 0:
		return spend{}, belowCounted
	case needsBaseline:
		return rest, toBaseline
	case rest == spend{}:
		return rest, nothingLeft
	}
	return rest, toCompaction
}

// opencodeSession es una fila de session_totals.
type opencodeSession struct {
	id                      string
	created                 time.Time
	parent                  string
	provider, model, effort string
	baseline                spend
	baselineAt, settledAt   time.Time
	compacted               bool
}

// frozen: sus usos ya no se corrigen, porque su suma es la de opencode.
func (s *opencodeSession) frozen() bool { return s.compacted || !s.baselineAt.IsZero() }

// needsBaseline: empezó antes de que se activara la telemetría por última vez, o no se
// sabe cuándo fue, y aún no se ha apartado lo que gastó hasta entonces.
func (s *opencodeSession) needsBaseline(activated time.Time) bool {
	if activated.IsZero() {
		return s.baselineAt.IsZero()
	}
	return s.created.Before(activated) && s.baselineAt.Before(activated)
}

// Finish completa las llamadas con lo de su sesión, las apunta como contadas y devuelve
// las compactaciones cuyo gasto ya se sabe.
func (t *opencodeTranslator) Finish(ctx context.Context, b Batch) ([]event.UsageEvent, error) {
	f := &finishing{t: t, b: b, sessions: map[string]*opencodeSession{}}
	answers, compactions, due := t.answers, t.compactions, t.due
	t.answers, t.compactions, t.due = nil, nil, nil
	if b.Reread {
		answers = nil // las de entonces: la cuenta ya va por delante
	}
	for _, l := range answers {
		if err := f.learn(ctx, l); err != nil {
			return nil, err
		}
	}
	for _, l := range compactions {
		if err := f.compacted(ctx, l); err != nil {
			return nil, err
		}
	}
	for i := range b.Uses {
		if err := f.use(ctx, &b.Uses[i]); err != nil {
			return nil, err
		}
	}
	for _, l := range answers {
		if err := f.await(ctx, l); err != nil {
			return nil, err
		}
	}
	for _, l := range due {
		if err := f.settle(ctx, l); err != nil {
			return nil, err
		}
	}
	return f.more, nil
}

type finishing struct {
	t        *opencodeTranslator
	b        Batch
	sessions map[string]*opencodeSession
	more     []event.UsageEvent
}

// session es la cuenta de una sesión; nula si aún no se conoce.
func (f *finishing) session(ctx context.Context, id string) (*opencodeSession, error) {
	if s, ok := f.sessions[id]; ok {
		return s, nil
	}
	s, err := loadOpencodeSession(ctx, f.b.Tx, id)
	if err != nil {
		return nil, err
	}
	f.sessions[id] = s
	return s, nil
}

// learn guarda lo que el servicio dice de una sesión.
func (f *finishing) learn(ctx context.Context, l journal.Line) error {
	if l.Attrs[answerGone] == true {
		return f.gone(ctx, l)
	}
	id := sessionOf(l)
	s, err := f.session(ctx, id)
	if err != nil {
		return err
	}
	if s == nil {
		s = &opencodeSession{id: id, created: unstamp(text(l.Attrs, answerCreated)), parent: text(l.Attrs, answerParent)}
		f.sessions[id] = s
	}
	s.provider, s.model, s.effort = text(l.Attrs, answerProvider), text(l.Attrs, answerModel), text(l.Attrs, answerEffort)
	return saveOpencodeSession(ctx, f.b.Tx, s)
}

// gone da por hecha la cuenta de una sesión que opencode ya no conoce: nadie dirá más
// de ella.
func (f *finishing) gone(ctx context.Context, l journal.Line) error {
	s, err := f.session(ctx, sessionOf(l))
	if err != nil {
		return err
	}
	pending, err := pendingCompactions(ctx, f.b.Tx, sessionOf(l), l.Start)
	if err != nil {
		return err
	}
	if err := deleteLines(ctx, f.b.Tx, pending); err != nil || s == nil {
		return err
	}
	s.baselineAt = l.Start
	return saveOpencodeSession(ctx, f.b.Tx, s)
}

// compacted deja una compactación a la espera de su gasto, salvo que ya se sepa.
func (f *finishing) compacted(ctx context.Context, l journal.Line) error {
	key, at, err := waitingKey(l)
	if err != nil || sessionOf(l) == "" || at.IsZero() {
		return nil // sin sesión no se le puede poner gasto: sale en la siguiente
	}
	s, err := f.session(ctx, sessionOf(l))
	if err != nil {
		return err
	}
	if s != nil {
		if done, err := f.again(ctx, s, l); err != nil || done {
			return err
		}
		if !at.After(s.settledAt) { // lo que gastó entró en una resta anterior o, si el reloj ha retrocedido, saldrá en la siguiente
			return nil
		}
	}
	return saveWaiting(ctx, f.b.Tx, opencodeKind, waiting{
		eventID: key, kind: opencodeKind, session: sessionOf(l), seen: f.t.now(), again: f.t.now().Add(maxWait), line: l,
	})
}

// again vuelve a sacar una compactación que ya salió, como salió.
func (f *finishing) again(ctx context.Context, s *opencodeSession, l journal.Line) (bool, error) {
	id, _ := event.ID(opencodeKind, l.Trace, l.Span) // si no valiera, no se llegaría aquí
	old, err := f.noted(id)
	if err != nil || old == nil {
		return false, err
	}
	c, found, err := loadCall(ctx, f.b.Tx, id)
	if err != nil {
		return false, err
	}
	var e event.UsageEvent
	switch {
	case found:
		// El gasto, el que se contó: un corte puede haber dejado otro en el diario. Y el
		// proveedor de entonces, que no se puede corregir.
		e = compaction(s, c.who, l, c.spend)
		e.ParserRev, e.Model, e.Effort = old.rev, old.Model, old.Effort
	case f.b.Reread: // la apuntó un corte y al final no salió
		return false, nil
	default: // se perdió state.db
		if waits, err := isWaiting(ctx, f.b.Tx, l); err != nil || waits {
			return false, err
		}
		by, err := f.modelOf(ctx, s, l.End)
		if err != nil {
			return false, err
		}
		e = compaction(s, by, l, spend{})
		old.restore(&e)
		if !f.sendable(e) { // no se sabe de quién era: se vuelve a restar
			return false, nil
		}
	}
	e.Context = f.b.Context(Folder{}, e.OccurredAt) // el de la primera vez, que pone el ejecutor
	f.more, s.compacted = append(f.more, e), true
	return true, errors.Join(saveCall(ctx, f.b.Tx, e), saveOpencodeSession(ctx, f.b.Tx, s))
}

// who es a quién se le pidió un uso.
type who struct{ provider, model string }

// modelOf es a quién se le atribuye una compactación acabada en t o antes, porque opencode
// no dice cuál la hizo: el modelo de su sesión o, si la persona no lo ha elegido y responde
// el de su configuración, el de la última llamada contada. Vacío, no se sabe.
func (f *finishing) modelOf(ctx context.Context, s *opencodeSession, t time.Time) (who, error) {
	if s.provider != "" && s.model != "" {
		return who{s.provider, s.model}, nil
	}
	by, at, err := lastCounted(ctx, f.b.Tx, s.id, t)
	if err != nil {
		return who{}, err
	}
	for _, e := range f.b.Uses { // al volver a leer el diario entero, los de este lote aún no están
		if e.Session.ExternalID == s.id && !e.OccurredAt.After(t) && e.OccurredAt.After(at) {
			by, at = who{e.Provider.Raw, e.Model.Raw}, e.OccurredAt
		}
	}
	return by, nil
}

// sendable dice si el uso de una compactación va a pasar las comprobaciones que hace el
// ejecutor al salir de aquí. Sin pasarlas no se apunta como contado: su gasto no saldría
// nunca. Las llamadas ya las han pasado, y use solo les pone valores válidos.
func (f *finishing) sendable(e event.UsageEvent) bool {
	e.Schema, e.DeviceID = event.SchemaVersion, UnassignedDevice
	return Check(&e, f.t.now(), futureSkew) == ""
}

// compaction es el uso de una compactación.
func compaction(s *opencodeSession, by who, l journal.Line, rest spend) event.UsageEvent {
	id, _ := event.ID(opencodeKind, l.Trace, l.Span) // si no valiera, no estaría esperando
	return event.UsageEvent{
		EventID:    id,
		OccurredAt: l.End,
		Tool:       event.Tool{Kind: opencodeKind, Version: optional(text(l.Res, "service.version"))},
		Session:    event.Session{ExternalID: s.id, ParentExternalID: optional(s.parent)},
		Provider:   event.Provider{Raw: by.provider},
		Model:      event.Model{Raw: by.model},
		Tokens:     event.Tokens{Input: rest.input, Output: rest.output, CacheRead: rest.cacheRead, CacheWrite5M: rest.cacheWrite},
		Reported:   reported(by.provider, &rest.cost),
		Speed:      event.UsageEventSpeedStandard,
		Initiator:  event.NewInitiator("compaction"),
		Effort:     effort(s.effort),
	}
}

// use completa una llamada con lo que su span no trae y la apunta como contada.
func (f *finishing) use(ctx context.Context, e *event.UsageEvent) error {
	s, err := f.session(ctx, e.Session.ExternalID)
	if err != nil {
		return err
	}
	old, err := f.noted(e.EventID)
	if err != nil {
		return err
	}
	// Sin carpeta salió sin saber nada de su sesión, y así se queda: el servidor no
	// admitiría otra sesión padre (D114).
	if s != nil && e.Context.Path != nil {
		e.Initiator = event.NewInitiator("agent")
		if s.parent != "" {
			e.Session.ParentExternalID, e.Initiator = optional(s.parent), event.NewInitiator("subagent")
		}
		if s.provider == e.Provider.Raw && s.model == e.Model.Raw { // el esfuerzo es del modelo
			e.Effort = effort(s.effort)
		}
	}
	frozen := s != nil && s.frozen()
	switch c, found, err := loadCall(ctx, f.b.Tx, e.EventID); {
	case err != nil:
		return err
	case old != nil && frozen:
		old.restore(e)
	case old != nil: // el esfuerzo es el de la sesión entonces, no el de ahora
		e.Effort = old.Effort
	case found: // la señal repetida de una llamada que ya salió: que no cambie nada
		e.ParserRev = c.rev
	}
	return saveCall(ctx, f.b.Tx, *e)
}

// notedUse es lo que el diario apuntó de un uso.
type notedUse struct {
	measures
	rev int
}

// noted es lo último que se apuntó de un uso; nulo si no ha salido.
func (f *finishing) noted(eventID string) (*notedUse, error) {
	rev, raw, ok := f.b.Noted(eventID)
	if !ok {
		return nil, nil
	}
	n := &notedUse{rev: rev}
	if err := json.Unmarshal(raw, &n.measures); err != nil {
		return nil, fmt.Errorf("decode noted measures: %w", err)
	}
	return n, nil
}

// restore deja un uso como salió: con sus medidas y su revisión.
func (n *notedUse) restore(e *event.UsageEvent) {
	e.ParserRev = n.rev
	e.Model, e.Tokens, e.Reported, e.Speed, e.DurationMs = n.Model, n.Tokens, n.Reported, n.Speed, n.DurationMs
	e.Initiator, e.Effort, e.ContextLimit, e.Estimated = n.Initiator, n.Effort, n.ContextLimit, n.Estimated
}

// await deja la respuesta del servicio para la pasada en que se resta, si hace falta.
func (f *finishing) await(ctx context.Context, l journal.Line) error {
	s, err := f.session(ctx, sessionOf(l))
	if err != nil || s == nil || l.Attrs[answerIdle] != true {
		return err
	}
	pending, err := pendingCompactions(ctx, f.b.Tx, s.id, l.Start)
	if err != nil || len(pending) == 0 && !s.needsBaseline(f.t.activated) {
		return err
	}
	// Con un uso ya contado y posterior a la pregunta, la resta saldría mal: el reloj ha
	// retrocedido, o esa llamada ha acabado entretanto. Se vuelve a preguntar.
	if _, last, err := lastCounted(ctx, f.b.Tx, s.id, forever); err != nil || last.After(l.Start) {
		return err
	}
	id, at, err := waitingKey(l)
	if err != nil {
		return err
	}
	return saveWaiting(ctx, f.b.Tx, opencodeKind, waiting{
		eventID: id, kind: opencodeKind, session: s.id, seen: at, again: at.Add(settleAfter), line: l,
	})
}

// settle hace la resta de una sesión con lo que contestó el servicio en una pasada
// anterior, y no la repite.
func (f *finishing) settle(ctx context.Context, l journal.Line) error {
	tx := f.b.Tx
	key, asked, err := waitingKey(l)
	if err != nil {
		return err
	}
	s, err := f.session(ctx, sessionOf(l))
	if err != nil || !f.t.ready {
		return err
	}
	if s == nil {
		return deleteWaiting(ctx, tx, key)
	}
	pending, err := pendingCompactions(ctx, tx, s.id, asked)
	if err != nil {
		return err
	}
	counted, err := countedUntil(ctx, tx, s.id, asked)
	if err != nil {
		return err
	}
	needsBaseline := s.needsBaseline(f.t.activated)
	rest, to := settle(answeredTotal(l), s.baseline.plus(counted), needsBaseline)
	switch {
	case to == toBaseline:
		s.baseline = s.baseline.plus(rest)
	case to == toCompaction && len(pending) > 0:
		last := pending[len(pending)-1]
		by, err := f.modelOf(ctx, s, asked)
		if err != nil {
			return err
		}
		e := compaction(s, by, last, rest)
		e.ParserRev = opencodeRev
		e.Context = f.b.Context(Folder{Path: text(l.Attrs, answerFolder)}, last.End)
		if !f.sendable(e) { // no se sabe a quién se le pidió: sin restar, sale en la siguiente
			return errors.Join(deleteLines(ctx, tx, pending), deleteWaiting(ctx, tx, key))
		}
		if err := saveCall(ctx, tx, e); err != nil {
			return err
		}
		f.more, s.compacted = append(f.more, e), true
	}
	if needsBaseline {
		s.baselineAt = asked
	}
	s.settledAt = asked
	if err := errors.Join(deleteLines(ctx, tx, pending), saveOpencodeSession(ctx, tx, s)); err != nil {
		return err
	}
	if s.frozen() {
		if err := saveFolders(ctx, tx, opencodeKind, []Folder{{Session: s.id, Agent: settledMark, At: asked}}, f.t.now()); err != nil {
			return err
		}
	}
	if to == belowCounted { // la cuenta el ejecutor, al volver a mirarla
		return renameWaiting(ctx, tx, key, l, malformedTotal)
	}
	return deleteWaiting(ctx, tx, key)
}

func answeredTotal(l journal.Line) spend {
	n := func(name string) int { v, _ := integer(l.Attrs, name); return v }
	total := spend{input: n(answerInput), output: n(answerOutput), cacheRead: n(answerCacheRead), cacheWrite: n(answerCacheWrite)}
	if c := decimal(l.Attrs, answerCost); c != nil {
		total.cost = *c
	}
	return total
}

func loadOpencodeSession(ctx context.Context, tx *sql.Tx, id string) (*opencodeSession, error) {
	s := &opencodeSession{id: id}
	var created string
	var parent, baselineAt, settledAt sql.NullString
	err := tx.QueryRowContext(ctx, `
		SELECT created_at, parent_id, provider, model, effort, input, output, cache_read, cache_write, cost_usd, baseline_at, settled_at, compacted
		FROM session_totals WHERE session_id = ?`, id).Scan(&created, &parent, &s.provider, &s.model, &s.effort,
		&s.baseline.input, &s.baseline.output, &s.baseline.cacheRead, &s.baseline.cacheWrite, &s.baseline.cost, &baselineAt, &settledAt, &s.compacted)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read opencode session: %w", err)
	}
	s.created, s.parent, s.baselineAt, s.settledAt = unstamp(created), parent.String, unstamp(baselineAt.String), unstamp(settledAt.String)
	return s, nil
}

func saveOpencodeSession(ctx context.Context, tx *sql.Tx, s *opencodeSession) error {
	when := func(t time.Time) *string {
		if t.IsZero() {
			return nil
		}
		return optional(stamp(t))
	}
	_, err := tx.ExecContext(ctx, `
		INSERT OR REPLACE INTO session_totals (session_id, created_at, parent_id, provider, model, effort,
			input, output, cache_read, cache_write, cost_usd, baseline_at, settled_at, compacted)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		s.id, stamp(s.created), optional(s.parent), s.provider, s.model, s.effort,
		s.baseline.input, s.baseline.output, s.baseline.cacheRead, s.baseline.cacheWrite, s.baseline.cost, when(s.baselineAt), when(s.settledAt), s.compacted)
	if err != nil {
		return fmt.Errorf("save opencode session: %w", err)
	}
	return nil
}

// sessionCall es una fila de session_calls.
type sessionCall struct {
	spend
	who
	rev int
}

func loadCall(ctx context.Context, tx *sql.Tx, eventID string) (c sessionCall, found bool, err error) {
	err = tx.QueryRowContext(ctx, `
		SELECT parser_rev, provider, model, input, output, cache_read, cache_write, cost_usd FROM session_calls WHERE event_id = ?`, eventID).
		Scan(&c.rev, &c.provider, &c.model, &c.input, &c.output, &c.cacheRead, &c.cacheWrite, &c.cost)
	if errors.Is(err, sql.ErrNoRows) {
		return c, false, nil
	}
	if err != nil {
		return c, false, fmt.Errorf("read counted use: %w", err)
	}
	return c, true, nil
}

// saveCall apunta un uso como contado. Si ya lo estaba, solo cambia con una revisión
// mayor, como en el servidor.
func saveCall(ctx context.Context, tx *sql.Tx, e event.UsageEvent) error {
	s := spendOf(e)
	_, err := tx.ExecContext(ctx, `
		INSERT INTO session_calls (event_id, session_id, occurred_at, parser_rev, provider, model, input, output, cache_read, cache_write, cost_usd)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (event_id) DO UPDATE SET parser_rev = excluded.parser_rev, model = excluded.model, input = excluded.input, output = excluded.output,
			cache_read = excluded.cache_read, cache_write = excluded.cache_write, cost_usd = excluded.cost_usd
		WHERE excluded.parser_rev > session_calls.parser_rev`,
		e.EventID, e.Session.ExternalID, stamp(e.OccurredAt), e.ParserRev, e.Provider.Raw, e.Model.Raw, s.input, s.output, s.cacheRead, s.cacheWrite, s.cost)
	if err != nil {
		return fmt.Errorf("save counted use: %w", err)
	}
	return nil
}

// forever es más tarde que cualquier hora.
var forever = time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC)

// lastCounted dice de quién es, y cuándo acabó, el último uso contado de una sesión
// acabado en t o antes; vacío si no hay.
func lastCounted(ctx context.Context, tx *sql.Tx, session string, t time.Time) (by who, at time.Time, err error) {
	var last string
	err = tx.QueryRowContext(ctx, `
		SELECT provider, model, occurred_at FROM session_calls WHERE session_id = ? AND occurred_at <= ? ORDER BY occurred_at DESC LIMIT 1`,
		session, stamp(t)).Scan(&by.provider, &by.model, &last)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return who{}, time.Time{}, fmt.Errorf("read last counted use: %w", err)
	}
	return by, unstamp(last), nil
}

// countedUntil es lo que suman los usos de una sesión acabados en t o antes.
func countedUntil(ctx context.Context, tx *sql.Tx, session string, t time.Time) (s spend, err error) {
	err = tx.QueryRowContext(ctx, `
		SELECT COALESCE(SUM(input), 0), COALESCE(SUM(output), 0), COALESCE(SUM(cache_read), 0), COALESCE(SUM(cache_write), 0), COALESCE(SUM(cost_usd), 0.0)
		FROM session_calls WHERE session_id = ? AND occurred_at <= ?`, session, stamp(t)).
		Scan(&s.input, &s.output, &s.cacheRead, &s.cacheWrite, &s.cost)
	if err != nil {
		return s, fmt.Errorf("sum counted uses: %w", err)
	}
	return s, nil
}

// pendingCompactions son las que esperan su gasto y acabaron en t o antes, en orden.
func pendingCompactions(ctx context.Context, tx *sql.Tx, session string, t time.Time) (out []journal.Line, err error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT line FROM waiting_calls WHERE source = ? AND session_id = ? AND json_extract(CAST(line AS TEXT), '$.kind') = ?`,
		opencodeKind, session, string(journal.Event))
	if err != nil {
		return nil, fmt.Errorf("read pending compactions: %w", err)
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	for rows.Next() {
		var raw []byte
		if err := rows.Scan(&raw); err != nil {
			return nil, fmt.Errorf("scan pending compaction: %w", err)
		}
		l, err := journal.Decode(raw)
		if err != nil {
			return nil, err
		}
		if !l.End.After(t) {
			out = append(out, l)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate pending compactions: %w", err)
	}
	slices.SortFunc(out, func(x, y journal.Line) int {
		return cmp.Or(x.End.Compare(y.End), strings.Compare(x.Span, y.Span))
	})
	return out, nil
}

func isWaiting(ctx context.Context, tx *sql.Tx, l journal.Line) (found bool, err error) {
	key, _, err := waitingKey(l)
	if err != nil {
		return false, err
	}
	if err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM waiting_calls WHERE event_id = ?)", key).Scan(&found); err != nil {
		return false, fmt.Errorf("read waiting compaction: %w", err)
	}
	return found, nil
}

func deleteLines(ctx context.Context, tx *sql.Tx, lines []journal.Line) error {
	for _, l := range lines {
		id, _, err := waitingKey(l)
		if err != nil {
			return err
		}
		if err := deleteWaiting(ctx, tx, id); err != nil {
			return err
		}
	}
	return nil
}

func renameWaiting(ctx context.Context, tx *sql.Tx, eventID string, l journal.Line, name string) error {
	l.Name = name
	raw, err := json.Marshal(l)
	if err != nil {
		return fmt.Errorf("encode waiting line: %w", err)
	}
	if _, err := tx.ExecContext(ctx, "UPDATE waiting_calls SET line = ? WHERE event_id = ?", raw, eventID); err != nil {
		return fmt.Errorf("rename waiting line: %w", err)
	}
	return nil
}
