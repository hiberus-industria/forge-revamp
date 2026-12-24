package translate

import (
	"context"
	"errors"
	"math/rand/v2"
	"reflect"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/opencode"
	"github.com/hiberus-industria/forge/cli/internal/journal"
)

// Pase lo que pase y llegue en el orden que llegue, la suma de los usos de una sesión es
// lo que opencode dice que ha gastado, menos lo que se apartó en su línea base. Se cierra
// con una compactación, que recoge los títulos y lo que una tabla vieja contó de menos.
func TestOpencodeAddsUpInAnyOrder(t *testing.T) {
	const groups, seeds = 8, 15
	var mu sync.Mutex
	did := map[string]int{}
	t.Run("seeds", func(t *testing.T) {
		for g := range groups {
			t.Run(itoa(g), func(t *testing.T) {
				t.Parallel()
				for seed := g * seeds; seed < (g+1)*seeds; seed++ {
					w := newWorld(t, uint64(seed))
					for range 60 {
						w.step()
					}
					w.finish()
					if t.Failed() {
						t.Fatalf("seed %d", seed)
					}
					mu.Lock()
					for what, n := range w.did {
						did[what] += n
					}
					mu.Unlock()
				}
			})
		}
	})
	// Sin esto, el test podría no probar nada.
	for _, what := range []string{"baseline", "compaction", "zero", "late", "cut", "reread", "race", "blind", "failed", "move", "back", "no model"} {
		if did[what] < 10 {
			t.Errorf("only %d of %q", did[what], what)
		}
	}
}

type world struct {
	t         testing.TB
	r         *rand.Rand
	h         *harness
	oc        *fakeOpencode
	tool      Tool
	activated time.Time // cero = no se sabe
	flying    []journal.Line
	sent      []journal.Line
	before    map[string]spend // lo gastado antes de activar
	server    map[string]event.UsageEvent
	did       map[string]int
	n         int
	ids       []string
	// back: el reloj ha retrocedido alguna vez.
	back bool
}

func newWorld(t testing.TB, seed uint64) *world {
	h := newHarness(t)
	oc := newFakeOpencode(h)
	w := &world{t: t, r: rand.New(rand.NewPCG(seed, 7)), h: h, oc: oc, server: map[string]event.UsageEvent{}, did: map[string]int{}, before: map[string]spend{}}
	w.tool = openCode(oc, oc.clock)
	old := w.tool.New
	w.tool.New = func() Translator { return &shortTable{old().(*opencodeTranslator)} }
	w.ids = []string{"ses_old", "ses_new", "ses_child"}
	oc.add("ses_old", "")
	for range w.r.IntN(4) { // sin telemetría: nada de esto llega
		w.h.now = w.h.now.Add(time.Minute)
		w.oc.spend("ses_old", w.random(), w.h.now)
	}
	w.before["ses_old"] = oc.sessions["ses_old"].total
	w.h.now = w.h.now.Add(time.Minute)
	if w.r.IntN(5) > 0 {
		w.activated = w.h.now
		h.exec("INSERT INTO settings (key, value) VALUES (?, ?)", "activated_at.opencode", w.activated.Format(time.RFC3339Nano))
	}
	w.h.now = w.h.now.Add(time.Minute)
	oc.add("ses_new", "")
	oc.add("ses_child", "ses_new")
	for _, id := range w.ids { // responde el modelo de su configuración
		if w.r.IntN(3) == 0 {
			oc.sessions[id].provider, oc.sessions[id].model, oc.sessions[id].variant = "", "", ""
			w.did["no model"]++
		}
	}
	return w
}

// shortTable lee una entrada de menos: la tabla de la revisión 1, que la 2 corrige.
type shortTable struct{ *opencodeTranslator }

func (s *shortTable) Call(l journal.Line) (*Call, string) {
	c, reason := s.opencodeTranslator.Call(l)
	if c != nil && l.Kind == journal.Call {
		c.Event.Tokens.Input--
	}
	return c, reason
}

func (w *world) random() spend {
	n := func(k int) int { return 1 + w.r.IntN(k) }
	return spend{n(5000), n(300), n(900), n(200), float64(n(9999)) / 1e6}
}

func (w *world) spanID() string { w.n++; return "0" + itoa(w.n) }

func (w *world) call(session string, end time.Time) {
	s := w.random()
	w.oc.spend(session, s, end)
	w.flying = append(w.flying, attemptSpan(session, w.spanID(), end, s, nil))
}

func (w *world) compact(session string, end time.Time, s spend) {
	w.oc.sessions[session].total = w.oc.sessions[session].total.plus(s)
	id := w.spanID()
	w.flying = append(w.flying, compileSpan(session, id, end), compactionSpan("SessionCompaction.background", session, id, end))
	if s != (spend{}) {
		w.did["compaction"]++
	} else {
		w.did["zero"]++
	}
}

func (w *world) step() {
	id := w.ids[w.r.IntN(len(w.ids))]
	w.h.now = w.h.now.Add(time.Duration(1+w.r.IntN(20)) * time.Second)
	switch k := w.r.IntN(100); {
	case k < 25:
		w.call(id, w.h.now)
	case k < 35:
		w.compact(id, w.h.now, w.random())
	case k < 38:
		w.compact(id, w.h.now, spend{}) // se cortó o falló
	case k < 40:
		w.oc.sessions[id].total = w.oc.sessions[id].total.plus(w.random()) // un título
	case k < 42: // un mensaje sin compactar
		w.flying = append(w.flying, compactionSpan("SessionCompaction.compact", id, w.spanID(), w.h.now))
	case k < 43:
		w.did["failed"]++
		w.flying = append(w.flying, attemptSpan(id, w.spanID(), w.h.now, spend{}, map[string]any{"error.type": true, "gen_ai.usage.input_tokens": nil, "gen_ai.usage.output_tokens": nil}))
	case k < 55:
		w.deliver(w.r.IntN(len(w.flying) + 1))
	case k < 58 && len(w.sent) > 0: // la herramienta repite un envío
		w.h.receive(w.sent[w.r.IntN(len(w.sent))])
	case k < 60:
		w.oc.stopped = !w.oc.stopped
	case k < 63:
		w.oc.sessions[id].active = !w.oc.sessions[id].active
	case k < 65:
		w.oc.race = func() { // una llamada entera entre una pregunta y otra
			w.did["race"]++
			w.h.now = w.h.now.Add(10 * time.Millisecond)
			w.call(id, w.h.now)
		}
	case k < 68:
		w.cut()
	case k < 71:
		w.reread()
	case k < 72:
		w.h.now = w.h.now.Add(25 * time.Hour)
	case k < 73:
		w.tool.Rev, w.tool.New = 2, openCode(w.oc, w.oc.clock).New
	case k < 75:
		w.did["move"]++
		w.oc.sessions[id].folder += "x"
		w.flying = append(w.flying, moveSpan(w.h.now))
	case k < 76 && w.r.IntN(4) == 0:
		// Menos con una respuesta ya guardada: una llamada de después parecería de antes, y no
		// hay con qué distinguirla.
		if one[int](w.h, "SELECT COUNT(*) FROM waiting_calls WHERE json_extract(CAST(line AS TEXT), '$.kind') = 'session'") > 0 {
			return
		}
		w.did["back"]++
		w.back = true
		w.h.now = w.h.now.Add(-time.Duration(w.r.IntN(200)) * time.Second)
	default:
		w.h.now = w.h.now.Add(time.Duration(w.r.IntN(60)) * time.Second)
		w.pass()
	}
}

// deliver hace llegar n señales, en cualquier orden.
func (w *world) deliver(n int) {
	w.r.Shuffle(len(w.flying), reflect.Swapper(w.flying))
	for _, l := range w.flying[:n] {
		if s, err := loadSessionRow(w.h, text(l.Attrs, "session.id")); err == nil && s.frozen() && l.Kind == journal.Call && !l.End.After(s.settledAt) {
			w.did["late"]++
		}
	}
	w.h.receive(w.flying[:n]...)
	w.sent = append(w.sent, w.flying[:n]...)
	w.flying = w.flying[n:]
}

func loadSessionRow(h *harness, id string) (*opencodeSession, error) {
	tx, err := h.db.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	s, err := loadOpencodeSession(context.Background(), tx, id)
	if s == nil {
		s = &opencodeSession{}
	}
	return s, err
}

func (w *world) reread() {
	w.did["reread"]++
	w.h.resync(opencodeKind, w.h.now.AddDate(0, 0, -w.r.IntN(3)-1))
	w.pass()
}

// cut es un corte del daemon a mitad de una pasada.
func (w *world) cut() {
	on := "INSERT ON outbox"
	if w.r.IntN(2) == 0 {
		on = "UPDATE ON cursors"
	}
	w.h.exec("CREATE TRIGGER cut BEFORE " + on + " BEGIN SELECT RAISE(ABORT, 'cut'); END")
	if _, err := w.h.runner.Pass(context.Background(), w.tool, w.h.filter, true); err != nil {
		w.did["cut"]++
	}
	w.h.exec("DROP TRIGGER cut")
	w.h.restart()
	w.collect()
}

func (w *world) pass() {
	r := w.h.pass(w.tool)[0]
	for reason, n := range r.Malformed {
		if reason != malformedTotal || !w.back { // con el reloj atrás, lo contado puede ir por delante
			w.t.Errorf("malformed: %d %s", n, reason)
		}
	}
	w.collect()
}

// collect hace de servidor: un uso solo cambia con una revisión mayor, y nunca lo que
// D114 da por inmutable.
func (w *world) collect() {
	for _, e := range w.h.send() {
		old, ok := w.server[e.EventID]
		if ok && e.ParserRev > old.ParserRev && (!old.OccurredAt.Equal(e.OccurredAt) || !reflect.DeepEqual(old.Session, e.Session) || !reflect.DeepEqual(old.Context, e.Context) || old.Provider != e.Provider) {
			w.t.Errorf("immutable data changed:\n%+v\n%+v", old, e)
		}
		if !ok && e.Context.Path == nil {
			w.did["blind"]++
		}
		if !ok || e.ParserRev > old.ParserRev {
			w.server[e.EventID] = e
		}
	}
}

func (w *world) finish() {
	w.oc.stopped, w.oc.race = false, nil
	if w.back { // hasta que el reloj vuelve a pasar por donde iba
		w.h.now = w.h.now.Add(time.Hour)
	}
	for _, id := range w.ids {
		w.oc.sessions[id].active = false
		w.h.now = w.h.now.Add(time.Second)
		w.call(id, w.h.now) // de alguna tiene que salir el modelo
		w.compact(id, w.h.now, spend{10_000, 10_000, 10_000, 10_000, 1})
	}
	w.deliver(len(w.flying))
	for range 6 {
		w.h.now = w.h.now.Add(time.Minute)
		w.pass()
	}
	if n := one[int](w.h, "SELECT COUNT(*) FROM waiting_calls"); n != 0 {
		w.t.Errorf("%d left waiting", n)
	}
	for _, id := range w.ids {
		var got spend
		for _, e := range w.server {
			if e.Session.ExternalID == id {
				got = got.plus(spendOf(e))
			}
		}
		row, err := loadSessionRow(w.h, id)
		must(w.t, err)
		if !row.baselineAt.IsZero() {
			w.did["baseline"]++
		}
		total := w.oc.sessions[id].total
		if rest := total.minus(got.plus(row.baseline)); rest != (spend{}) {
			w.t.Errorf("%s: %+v without counting", id, rest)
		}
		// Lo anterior a Forge nunca sale como uso, y una sesión posterior no aparta nada.
		if over := total.minus(got.plus(w.before[id])); min(over.input, over.output, over.cacheRead, over.cacheWrite) < 0 || over.cost < 0 {
			w.t.Errorf("%s: invented %+v", id, over)
		}
		if id != "ses_old" && !w.activated.IsZero() && !row.baselineAt.IsZero() {
			w.t.Errorf("%s has a baseline", id)
		}
	}
}

// fakeOpencode es el servicio de opencode.
type fakeOpencode struct {
	h        *harness
	sessions map[string]*fakeSession
	stopped  bool
	// asked son las pasadas en que se le preguntó, y gets, las sesiones por las que se hizo.
	asked, gets int
	// race es lo que pasa mientras se le pregunta, una vez.
	race func()
	// actives son las veces que ha dicho qué sesiones responden, y failAt, en cuál falla.
	actives, failAt int
}

type fakeSession struct {
	parent, folder           string
	provider, model, variant string
	created, idle            time.Time
	// busy es cuándo empezó a responder. Cero, justo antes de idle.
	busy                 time.Time
	total                spend
	active, broken, hung bool
}

func newFakeOpencode(h *harness) *fakeOpencode {
	return &fakeOpencode{h: h, sessions: map[string]*fakeSession{}}
}

func (f *fakeOpencode) clock() time.Time { return f.h.now }

func (f *fakeOpencode) add(id, parent string) *fakeSession {
	f.sessions[id] = &fakeSession{parent: parent, folder: "/home/ana/" + id, variant: "high", provider: "mock", model: "m", created: f.h.now}
	return f.sessions[id]
}

// spend es una llamada que acaba en t.
func (f *fakeOpencode) spend(id string, s spend, t time.Time) {
	f.sessions[id].total, f.sessions[id].idle = f.sessions[id].total.plus(s), t
}

func (f *fakeOpencode) Running(context.Context) (opencode.Conn, bool, error) {
	f.asked++
	return opencode.Conn{}, !f.stopped, nil
}

func (f *fakeOpencode) Active(context.Context, opencode.Conn) (map[string]bool, error) {
	if f.actives++; f.actives == f.failAt {
		return nil, errors.New("cannot say")
	}
	out := map[string]bool{}
	for id, s := range f.sessions {
		if s.active {
			out[id] = true
		}
	}
	return out, nil
}

func (f *fakeOpencode) Session(ctx context.Context, _ opencode.Conn, id string) (opencode.Session, error) {
	f.gets++
	if race := f.race; race != nil {
		f.race = nil
		race()
	}
	s, ok := f.sessions[id]
	if !ok {
		return opencode.Session{}, opencode.ErrNoSession
	}
	if s.broken {
		return opencode.Session{}, errors.New("unexpected answer")
	}
	if s.hung {
		select {
		case <-ctx.Done():
		case <-time.After(5 * time.Second):
			f.h.t.Error("nobody stops asking")
		}
		return opencode.Session{}, errors.New("no answer")
	}
	busy := s.busy
	if busy.IsZero() {
		busy = s.idle.Add(-time.Millisecond)
	}
	out := opencode.Session{
		Parent: s.parent, Directory: s.folder, Created: s.created, Idle: s.idle, Busy: busy, Provider: s.provider, Model: s.model, Variant: s.variant, Cost: s.total.cost,
		Tokens: opencode.Tokens{Input: s.total.input, Output: s.total.output - s.total.output/3, Reasoning: s.total.output / 3},
	}
	out.Tokens.Cache.Read, out.Tokens.Cache.Write = s.total.cacheRead, s.total.cacheWrite
	return out, nil
}

func opencodeSpan(kind journal.Kind, name, session, span string, end time.Time) journal.Line {
	return journal.Line{Kind: kind, Source: opencodeKind, Origin: journal.Port, Name: name, Start: end.Add(-time.Second), End: end, Trace: "f0", Span: span,
		Res: map[string]any{"service.name": "opencode", "service.version": "2.5.0"}, Attrs: map[string]any{"session.id": session}}
}

// attemptSpan es una llamada, con los tokens como van en el span: la entrada, con la caché.
func attemptSpan(session, span string, end time.Time, s spend, extra map[string]any) journal.Line {
	l := opencodeSpan(journal.Call, "SessionStep.attempt", session, span, end)
	cost := number(strconv.FormatFloat(s.cost, 'g', -1, 64))
	for k, v := range map[string]any{
		"gen_ai.provider.name": "mock", "gen_ai.request.model": "m", "gen_ai.usage.input_tokens": number(itoa(s.input + s.cacheRead + s.cacheWrite)),
		"gen_ai.usage.output_tokens": number(itoa(s.output)), "gen_ai.usage.cache_read.input_tokens": number(itoa(s.cacheRead)),
		"gen_ai.usage.cache_creation.input_tokens": number(itoa(s.cacheWrite)), "opencode.usage.cost_usd": cost,
	} {
		l.Attrs[k] = v
	}
	for k, v := range extra {
		if v == nil {
			delete(l.Attrs, k)
			continue
		}
		l.Attrs[k] = v
	}
	return l
}

func compactionSpan(name, session, span string, end time.Time) journal.Line {
	return opencodeSpan(journal.Event, name, session, span, end)
}

// moveSpan dice que alguna sesión se ha movido, y no cuál.
func moveSpan(end time.Time) journal.Line {
	l := opencodeSpan(journal.Event, "SessionMove.move", "", "0d", end)
	l.Attrs = nil
	return l
}

// compileSpan es la señal de que llamó al modelo dentro de parent.
func compileSpan(session, parent string, end time.Time) journal.Line {
	l := opencodeSpan(journal.Work, "LLM.compile", session, "c"+parent, end)
	l.Parent = parent
	return l
}
