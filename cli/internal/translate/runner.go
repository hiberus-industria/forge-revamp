package translate

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"slices"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/channels"
	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/gitctx"
	"github.com/hiberus-industria/forge/cli/internal/journal"
	"github.com/hiberus-industria/forge/cli/internal/queue"
)

const (
	// batchCalls son las llamadas que se guardan de una vez.
	batchCalls = 500
	// batchLines son los registros que se leen como mucho para juntarlas, de esta
	// herramienta o de otra.
	batchLines = 20_000
	// passBudget es lo que puede durar la pasada de una herramienta: lo que quede de un
	// diario largo sigue en la siguiente, y mientras tanto se envía.
	passBudget = 20 * time.Second
	// futureSkew es el margen de una hora adelantada (D104).
	futureSkew = time.Hour
	// maxUnknown son los atributos desconocidos que caben en un informe.
	maxUnknown = 64
)

// Runner es el ejecutor de los traductores: del diario a la cola. Uno por daemon, y de
// una herramienta en una: es el único que escribe sus tablas.
type Runner struct {
	db      *sql.DB
	dir     string
	journal *journal.Writer
	queue   *queue.Queue
	env     collect.Env
	log     *slog.Logger
	tools   []Tool
	now     func() time.Time
	hosts   gitctx.HostResolver
	// Los de arriba; los tests los acortan.
	calls, lines int
	budget       time.Duration
}

// Config son las dependencias del ejecutor.
type Config struct {
	DB *sql.DB
	// Dir es la carpeta del diario.
	Dir string
	// Env da el home y git, para el contexto de cada uso.
	Env collect.Env
	// Hosts traduce el alias SSH de un repo que llega en una señal (nil = no se traduce).
	Hosts gitctx.HostResolver
	Log   *slog.Logger
	Tools []Tool
}

// NewRunner crea el ejecutor.
func NewRunner(c Config) *Runner {
	return &Runner{
		db: c.DB, dir: c.Dir, journal: journal.NewWriter(c.Dir, daemonProcess), queue: queue.New(c.DB), env: c.Env,
		hosts: c.Hosts, log: c.Log, tools: c.Tools, now: time.Now, calls: batchCalls, lines: batchLines, budget: passBudget,
	}
}

// SetClock cambia el reloj (tests).
func (r *Runner) SetClock(now func() time.Time) { r.now = now }

// Tools son las herramientas que traduce.
func (r *Runner) Tools() []Tool { return r.tools }

// Knows dice si alguna de sus herramientas da ese tool.kind.
func (r *Runner) Knows(kind string) bool {
	return slices.ContainsFunc(r.tools, func(t Tool) bool { return slices.Contains(t.Kinds, kind) })
}

// Rereads dice si hay relecturas pendientes.
func (r *Runner) Rereads(ctx context.Context) (bool, error) {
	for _, t := range r.tools {
		pending, err := pendingResyncs(ctx, r.db, t)
		if err != nil || len(pending) > 0 {
			return len(pending) > 0, err
		}
	}
	return false, nil
}

func pendingResyncs(ctx context.Context, db collect.Querier, t Tool) ([]collect.Resync, error) {
	var out []collect.Resync
	for _, kind := range t.Kinds {
		rs, err := collect.PendingResyncs(ctx, db, kind)
		if err != nil {
			return nil, err
		}
		out = append(out, rs...)
	}
	return out, nil
}

// position es la de una lectura del diario (cursors.position).
type position struct {
	// Read es hasta dónde se han traducido las señales.
	Read journal.Position `json:"read"`
	// Notes es desde dónde puede haber apuntes de usos que no llegaron a guardarse: el
	// apunte va antes que la transacción. Solo avanza con todo lo leído ya guardado.
	Notes journal.Position `json:"notes,omitempty"`
	// Since y Requests son de una relectura: desde cuándo, y qué peticiones cumple.
	Since    time.Time `json:"since,omitzero"`
	Requests []string  `json:"requests,omitempty"`
}

// reading es una lectura del diario: la de cada pasada, que sigue donde se quedó, o una
// relectura desde un día, que va aparte para no mover la otra.
type reading struct {
	key        string
	position   position
	translator Translator
	notes      *notes
	reread     bool
}

// rereadKey es la clave en cursors de la relectura de una fuente.
func rereadKey(source string) string { return source + "/reread" }

// pass es una pasada de una herramienta.
type pass struct {
	*Runner
	tool     Tool
	filter   channels.Filter
	rereads  bool
	now      time.Time
	deadline time.Time
	reports  map[string]*Report
}

// Pass traduce lo nuevo del diario de una herramienta y deja en la cola los usos que
// paga Hiberus (D58). Devuelve un informe por tool.kind, también si falla a medias: lo
// que cuenta ya está guardado, y lo que falta se repite en la pasada siguiente.
//
// Con rereads hace también las relecturas pendientes. Sin él se quedan como están: con
// una lista de canales vieja descartarían otra vez lo que vienen a recuperar.
func (r *Runner) Pass(ctx context.Context, t Tool, f channels.Filter, rereads bool) ([]Report, error) {
	p := &pass{Runner: r, tool: t, filter: f, rereads: rereads, now: r.now().UTC(), deadline: time.Now().Add(r.budget), reports: map[string]*Report{}}
	for _, kind := range t.Kinds {
		p.report(kind)
	}
	err := p.run(ctx)
	counts, cerr := countWaiting(ctx, r.db, t.Source)
	out := make([]Report, len(t.Kinds))
	for i, kind := range t.Kinds {
		p.reports[kind].Waiting = counts[kind]
		out[i] = *p.reports[kind]
	}
	return out, errors.Join(err, cerr)
}

func (p *pass) report(kind string) *Report {
	if p.reports[kind] == nil {
		p.reports[kind] = &Report{Kind: kind, Discarded: map[string]int64{}, Malformed: map[string]int{}, Unknown: map[string]int{}}
	}
	return p.reports[kind]
}

func (p *pass) run(ctx context.Context) error {
	live := &reading{key: p.tool.Source, translator: p.tool.New()}
	if _, err := loadCursor(ctx, p.db, live.key, &live.position, live.translator); err != nil {
		return err
	}
	if im, ok := live.translator.(Importer); ok {
		if err := im.Import(ctx, Env{DB: p.db, Journal: p.journal, Dir: p.dir}); err != nil {
			p.log.WarnContext(ctx, "cannot import signals", "source", p.tool.Source, "error", err)
		}
	}
	var err error
	if live.notes, err = loadNotes(p.dir, p.tool.Source, live.position.Notes, time.Time{}); err != nil {
		return err
	}
	done, err := p.read(ctx, live)
	if err != nil || !done {
		return err
	}
	if done, err = p.wake(ctx, live); err != nil || !done {
		return err
	}
	if !maps.Equal(live.position.Notes, live.notes.end) {
		live.position.Notes = live.notes.end
		if err := p.inTx(ctx, func(tx *sql.Tx) error {
			return errors.Join(saveCursor(ctx, tx, live.key, live.position, live.translator, p.now), pruneFolders(ctx, tx, p.tool.Source, p.now))
		}); err != nil {
			return err
		}
	}
	if !p.rereads {
		return nil
	}
	return p.reread(ctx)
}

// reread hace las relecturas pendientes, o sigue la que haya a medias. Vuelve a
// traducir lo ya leído; los usos conservan el contexto con que salieron.
func (p *pass) reread(ctx context.Context) error {
	pending, err := pendingResyncs(ctx, p.db, p.tool)
	if err != nil || len(pending) == 0 {
		return err
	}
	again := &reading{key: rereadKey(p.tool.Source), translator: p.tool.New(), reread: true}
	found, err := loadCursor(ctx, p.db, again.key, &again.position, again.translator)
	if err != nil {
		return err
	}
	if !found {
		again.position.Since = pending[0].Since
		for _, q := range pending {
			again.position.Requests = append(again.position.Requests, q.ID)
			if q.Since.Before(again.position.Since) {
				again.position.Since = q.Since
			}
		}
	}
	if again.notes, err = loadNotes(p.dir, p.tool.Source, nil, again.position.Since); err != nil {
		return err
	}
	done, err := p.read(ctx, again)
	if err != nil || !done {
		return err
	}
	finished := slices.DeleteFunc(pending, func(q collect.Resync) bool { return !slices.Contains(again.position.Requests, q.ID) })
	return p.inTx(ctx, func(tx *sql.Tx) error {
		return errors.Join(deleteCursor(ctx, tx, again.key), collect.CompleteResyncs(ctx, tx, finished, p.now))
	})
}

// read recorre el diario por lotes, cada uno con su transacción, hasta el final (true)
// o hasta que se acaba el tiempo.
func (p *pass) read(ctx context.Context, rd *reading) (done bool, err error) {
	r := journal.NewReader(p.dir, rd.position.Read, rd.position.Since)
	defer r.Close()
	for !done {
		if err := ctx.Err(); err != nil {
			return false, fmt.Errorf("translate %s: %w", p.tool.Source, err)
		}
		b := p.newBatch(rd)
		lines, calls := 0, 0
		for lines < p.lines && calls < p.calls {
			if !r.Next() {
				done = true
				break
			}
			lines++
			l := r.Line()
			if l.Source != p.tool.Source || l.Kind == journal.Usage {
				continue
			}
			b.observe(l)
			if l.Kind == journal.Call {
				b.call(l)
				calls++
			}
		}
		if err := r.Err(); err != nil {
			return false, err
		}
		if next := r.Position(); !maps.Equal(next, rd.position.Read) {
			rd.position.Read = next
			if err := b.commit(ctx); err != nil {
				return false, err
			}
		}
		if !done && time.Now().After(p.deadline) {
			return false, nil
		}
	}
	if n := r.Broken(); n > 0 {
		p.log.WarnContext(ctx, "journal lines that cannot be read", "source", p.tool.Source, "lines", n)
	}
	return true, nil
}

// wake vuelve a mirar las llamadas que esperaban algo que ya ha llegado, o que ya han
// esperado bastante.
func (p *pass) wake(ctx context.Context, rd *reading) (done bool, err error) {
	for {
		due, err := dueWaiting(ctx, p.db, p.tool.Source, p.now, p.calls)
		if err != nil || len(due) == 0 {
			return err == nil, err
		}
		b := p.newBatch(rd)
		for _, w := range due {
			b.woken(w)
		}
		if err := b.commit(ctx); err != nil {
			return false, err
		}
		if time.Now().After(p.deadline) {
			return false, nil
		}
	}
}

func (p *pass) inTx(ctx context.Context, f func(tx *sql.Tx) error) error {
	tx, err := p.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin translation: %w", err)
	}
	if err := f(tx); err != nil {
		return errors.Join(err, tx.Rollback())
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit translation: %w", err)
	}
	return nil
}

// batch es lo que se guarda en una transacción.
type batch struct {
	*pass
	rd      *reading
	calls   []pending
	folders []Folder
	// bySession son las carpetas de las sesiones de sus llamadas.
	bySession map[string][]Folder
	// gone son las llamadas que esperaban y ya no.
	gone []string
	// Lo que se suma al informe si se llega a guardar.
	malformed []malformed
	missing   map[string]int
	signals   []signal
}

type pending struct {
	Call
	// waited es la clave con la que esperaba en waiting_calls. Vacía, acaba de llegar.
	waited string
}

type malformed struct{ kind, reason string }

type signal struct {
	kind    string
	line    journal.Kind
	at      time.Time
	unknown []string
}

func (p *pass) newBatch(rd *reading) *batch {
	return &batch{pass: p, rd: rd, bySession: map[string][]Folder{}, missing: map[string]int{}}
}

func (b *batch) observe(l journal.Line) {
	o := b.rd.translator.Observe(l)
	b.folders = append(b.folders, o.Folders...)
	kind := b.rd.translator.Kind(l)
	b.missing[kind] += o.Missing
	if l.Kind == journal.Folder || l.Kind == journal.Session {
		return // no son señales de su telemetría
	}
	b.signals = append(b.signals, signal{kind: kind, line: l.Kind, at: signalTime(l), unknown: slices.Collect(maps.Keys(l.Unknown))})
}

func (b *batch) call(l journal.Line) { b.add(l, b.now, "") }

func (b *batch) woken(w waiting) { b.add(w.line, w.seen, w.eventID) }

// add traduce una llamada. waited es su eventId si estaba esperando.
func (b *batch) add(l journal.Line, seen time.Time, waited string) {
	kind := b.rd.translator.Kind(l)
	c, reason := b.rd.translator.Call(l)
	if c != nil {
		b.finish(&c.Event)
		if reason = collect.Check(&c.Event, b.now, futureSkew); reason == "" && (waited != "" || !c.Event.OccurredAt.Before(b.rd.position.Since)) {
			c.SeenAt = seen
			b.calls = append(b.calls, pending{Call: *c, waited: waited})
			if waited != c.Event.EventID && waited != "" { // la tabla de ahora le da otra clave
				b.gone = append(b.gone, waited)
			}
			return
		}
	}
	if reason != "" {
		b.malformed = append(b.malformed, malformed{kind: kind, reason: reason})
	}
	if waited != "" { // con la tabla de ahora ya no es un uso
		b.gone = append(b.gone, waited)
	}
}

// finish pone lo que es igual en todos los usos de la herramienta. La revisión, salvo en
// el que un Finisher deja con la que tenía.
func (p *pass) finish(e *event.UsageEvent) {
	e.Schema, e.DeviceID = event.SchemaVersion, collect.UnassignedDevice
	if e.ParserRev == 0 {
		e.ParserRev = p.tool.Rev
	}
}

// sorted es lo que sale de un lote ya resuelto.
type sorted struct {
	uses  []event.UsageEvent
	waits []waiting
	// late son las que se han mirado y siguen esperando, con la misma clave.
	late []waiting
	gone []string
}

// sort decide qué hacer con cada llamada y pone su contexto a las que salen.
func (b *batch) sort(ctx context.Context) (sorted, error) {
	out := sorted{gone: b.gone}
	inBatch := map[string]bool{}
	for _, c := range b.calls {
		id := c.Event.EventID
		n, noted := b.rd.notes.byEvent[id]
		if n.done || inBatch[id] { // la herramienta la envió dos veces
			if c.waited != "" {
				out.gone = append(out.gone, id)
			}
			continue
		}
		var a Answer
		if noted { // ya salió una vez: con el mismo contexto
			a.Do = Send
			c.Event.Context = *n.context
		} else {
			folders, err := b.foldersOf(ctx, c.Event.Session.ExternalID)
			if err != nil {
				return sorted{}, err
			}
			if a = b.rd.translator.Locate(c.Call, folders, b.now); a.Do == Send {
				c.Event.Context = b.contextOf(ctx, a.Folder, c.Event.OccurredAt)
			}
		}
		switch a.Do {
		case Wait:
			w := waiting{eventID: id, kind: c.Event.Tool.Kind, session: c.Event.Session.ExternalID, seen: c.SeenAt, again: a.Again, line: c.Line}
			if w.again.IsZero() {
				w.again = c.SeenAt.Add(maxWait)
			}
			if !w.again.After(b.now) {
				w.again = b.now.Add(time.Nanosecond)
			}
			if c.waited == id {
				out.late = append(out.late, w)
			} else {
				out.waits = append(out.waits, w)
			}
			continue
		case Send:
			out.uses = append(out.uses, c.Event)
		case Drop:
		}
		inBatch[id] = true
		out.gone = append(out.gone, id)
	}
	return out, nil
}

// foldersOf son las carpetas de una sesión: las guardadas y las de este lote.
func (b *batch) foldersOf(ctx context.Context, session string) ([]Folder, error) {
	if known, ok := b.bySession[session]; ok {
		return known, nil
	}
	all, err := loadFolders(ctx, b.db, b.tool.Source, session)
	if err != nil {
		return nil, err
	}
	for _, f := range b.folders {
		if f.Session == session {
			all = append(all, f)
		}
	}
	slices.SortStableFunc(all, func(x, y Folder) int { return x.At.Compare(y.At) })
	b.bySession[session] = all
	return all, nil
}

// contextOf es el contexto de un uso: el de su carpeta en el momento de la llamada
// (D66) o, si la herramienta no da carpeta, el repo y la rama que diga, con el alias SSH
// de su host resuelto como el de origin.
func (p *pass) contextOf(ctx context.Context, f Folder, at time.Time) event.Context {
	if f.Path == "" {
		repo := f.Repo
		if canonical, err := gitctx.CanonicalRepo(ctx, "ssh://"+repo, p.hosts); err == nil {
			repo = canonical
		}
		return event.Context{Repo: optional(repo), Branch: optional(f.Branch)}
	}
	return collect.ResolveContext(ctx, p.env, f.Path, "", at)
}

// commit guarda el lote entero o nada. Los usos se apuntan antes en el diario con el
// contexto con que salen: si la transacción no acaba, la pasada siguiente los
// encuentra apuntados y salen igual, aunque su carpeta ya no exista.
func (b *batch) commit(ctx context.Context) error {
	s, err := b.sort(ctx)
	if err != nil {
		return err
	}
	var queued map[string]int
	var discarded map[api.DiscardedChannel]int64
	err = b.inTx(ctx, func(tx *sql.Tx) error {
		if f, ok := b.rd.translator.(Finisher); ok {
			more, err := f.Finish(ctx, Batch{
				Tx: tx, Uses: s.uses, Reread: b.rd.reread, Noted: b.rd.notes.last,
				Context: func(f Folder, at time.Time) event.Context { return b.contextOf(ctx, f, at) },
			})
			if err != nil {
				return err
			}
			s.uses = b.finished(append(s.uses, more...))
		}
		if err := b.note(s.uses); err != nil {
			return err
		}
		var err error
		if queued, discarded, err = b.enqueue(ctx, tx, s.uses); err != nil {
			return err
		}
		return b.save(ctx, tx, s)
	})
	if err != nil {
		return err
	}
	b.tally(s, queued, discarded)
	return nil
}

// finished son los usos que deja un Finisher: pasan las mismas comprobaciones que los
// traducidos y, si ya salieron una vez, conservan su contexto.
func (b *batch) finished(uses []event.UsageEvent) []event.UsageEvent {
	out := uses[:0]
	for _, e := range uses {
		b.finish(&e)
		if n, ok := b.rd.notes.byEvent[e.EventID]; ok {
			e.Context = *n.context
		}
		if reason := collect.Check(&e, b.now, futureSkew); reason != "" {
			b.malformed = append(b.malformed, malformed{kind: e.Tool.Kind, reason: reason})
			continue
		}
		out = append(out, e)
	}
	return out
}

// note apunta los usos en el diario. Uno que ya lo estaba, solo si algo ha cambiado.
func (b *batch) note(uses []event.UsageEvent) error {
	var lines []journal.Line
	for _, e := range uses {
		u, err := useOf(e, b.tool.KeepMeasures)
		if err != nil {
			return err
		}
		if n, ok := b.rd.notes.byEvent[e.EventID]; !ok || n.rev != u.Rev {
			lines = append(lines, journal.Line{Kind: journal.Usage, Source: b.tool.Source, Use: &u})
			b.rd.notes.add(u)
		}
	}
	if err := b.journal.Append(lines); err != nil {
		return fmt.Errorf("note translated usage: %w", err)
	}
	return nil
}

// enqueue deja en la cola los usos de los canales que paga Hiberus y cuenta los demás. Una
// señal que la herramienta reenvía y se lee en otra pasada suma otra vez en ese contador,
// que es orientativo: aquí es igual que un uso apuntado cuya transacción se cortó, y ese
// está sin contar. En la cola no se duplica: su clave es la misma.
func (b *batch) enqueue(ctx context.Context, tx *sql.Tx, uses []event.UsageEvent) (map[string]int, map[api.DiscardedChannel]int64, error) {
	keep, discarded := b.filter.Split(uses)
	queued := map[string]int{}
	for kind, events := range byKind(keep) {
		n, err := b.queue.EnqueueTx(ctx, tx, events)
		if err != nil {
			return nil, nil, err
		}
		queued[kind] = n
	}
	if b.rd.reread { // ya se contaron la primera vez
		return queued, nil, nil
	}
	return queued, discarded, channels.AddDiscardedTo(ctx, tx, discarded)
}

func byKind(events []event.UsageEvent) map[string][]event.UsageEvent {
	out := map[string][]event.UsageEvent{}
	for _, e := range events {
		out[e.Tool.Kind] = append(out[e.Tool.Kind], e)
	}
	return out
}

func (b *batch) save(ctx context.Context, tx *sql.Tx, s sorted) error {
	for _, w := range s.waits {
		if err := saveWaiting(ctx, tx, b.tool.Source, w); err != nil {
			return err
		}
	}
	for _, w := range s.late {
		if err := postpone(ctx, tx, w); err != nil {
			return err
		}
	}
	for _, id := range s.gone {
		if err := deleteWaiting(ctx, tx, id); err != nil {
			return err
		}
	}
	// Después de las que esperan: también despierta a las de este lote.
	if err := saveFolders(ctx, tx, b.tool.Source, b.folders, b.now); err != nil {
		return err
	}
	return saveCursor(ctx, tx, b.rd.key, b.rd.position, b.rd.translator, b.now)
}

// tally pasa al informe un lote ya guardado. Una relectura no cuenta otra vez lo que ya
// se contó; solo lo que ha entrado en la cola.
func (b *batch) tally(s sorted, queued map[string]int, discarded map[api.DiscardedChannel]int64) {
	for _, e := range s.uses {
		b.rd.notes.sent(e.EventID)
	}
	for kind, n := range queued {
		b.report(kind).Queued += n
	}
	if b.rd.reread {
		return
	}
	for _, x := range b.signals {
		r := b.report(x.kind)
		at := x.at
		if at.After(b.now) { // un reloj adelantado no puede dejarla en el futuro
			at = b.now
		}
		later(&r.LastSignal, at)
		if x.line == journal.Work {
			later(&r.LastWork, at)
		}
		for _, name := range x.unknown {
			if _, ok := r.Unknown[name]; ok || len(r.Unknown) < maxUnknown {
				r.Unknown[name]++
			}
		}
	}
	for _, c := range b.calls {
		if r := b.report(c.Event.Tool.Kind); c.waited == "" {
			r.Calls++
			later(&r.LastCall, c.Event.OccurredAt)
		}
	}
	for _, m := range b.malformed {
		b.report(m.kind).Malformed[m.reason]++
	}
	for kind, n := range b.missing {
		b.report(kind).Missing += n
	}
	for ch, n := range discarded {
		b.report(ch.ToolKind).Discarded[ch.ProviderRaw] += n
	}
}

func later(t *time.Time, at time.Time) {
	if at.After(*t) {
		*t = at
	}
}
