package translate

import (
	"slices"
	"strconv"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/opencode"
	"github.com/hiberus-industria/forge/cli/internal/journal"
)

const (
	opencodeKind = "opencode"
	opencodeRev  = 1
	// malformedTotal: opencode dice que la sesión ha gastado menos de lo que Forge ha
	// contado.
	malformedTotal = "total_below_counted"
	// creditsPerUSD: 1 crédito de Copilot = 0,01 $ (D101).
	creditsPerUSD = 100
	// settledMark, como subagente, es una marca y no una carpeta: hasta esa hora, lo que
	// gastó la sesión ya está contado en una compactación o en su línea base.
	settledMark = "settled"
)

// openCode envía cada llamada en un span con sus tokens, sin la carpeta, el esfuerzo ni la
// sesión padre, y las compactaciones, sin tokens. Lo que falta sale de lo que contesta su
// servicio (04-acl.md § opencode): opencodeask.go pregunta y opencodetotals.go resta.
func openCode(api sessionAPI, now func() time.Time) Tool {
	return Tool{
		Source: opencodeKind, Kinds: []string{opencodeKind}, Rev: opencodeRev, KeepMeasures: true,
		New: func() Translator { return &opencodeTranslator{api: api, now: now} },
	}
}

var _ sessionAPI = opencode.Service{}

type opencodeTranslator struct {
	api sessionAPI
	now func() time.Time
	// activated es cuándo se activó su telemetría; cero, si no se sabe. Lo lee Import, y sin
	// ready no se resta nada.
	activated time.Time
	ready     bool

	// Compiled es cuándo se vio un LLM.compile, por el span del que cuelga, y Idle, las
	// compactaciones en las que no se ha visto ninguno. Llegan en cualquier orden.
	Compiled map[string]time.Time    `json:"compiled,omitempty"`
	Idle     map[string]journal.Line `json:"idle,omitempty"`
	// Moves es cuándo se ha movido alguna sesión a otra carpeta, en orden: opencode no dice
	// cuál. La última se recuerda siempre.
	Moves []time.Time `json:"moves,omitempty"`

	// Lo de este lote, que mira Finish: respuestas del servicio, compactaciones que
	// llamaron al modelo y respuestas a las que ya toca restar.
	answers     []journal.Line
	compactions []journal.Line
	due         []journal.Line
}

func (*opencodeTranslator) Kind(journal.Line) string { return opencodeKind }

func (t *opencodeTranslator) Observe(l journal.Line) Observation {
	var out []Folder
	switch {
	case l.Kind == journal.Session:
		t.answers = append(t.answers, l)
		if at := answeredFor(l); !at.IsZero() {
			// Sin carpeta si opencode ya no conoce la sesión: no hay nada que esperar.
			out = append(out, Folder{Session: text(l.Attrs, answerSession), At: at, Path: text(l.Attrs, answerFolder)})
		}
	case l.Name == "SessionMove.move" && !l.End.IsZero():
		t.Moves = append(t.Moves, l.End)
		slices.SortFunc(t.Moves, time.Time.Compare)
	case l.Name == "LLM.compile" && l.Parent != "":
		if c, ok := t.Idle[l.Parent]; ok {
			delete(t.Idle, l.Parent)
			t.compactions = append(t.compactions, c)
			break
		}
		if t.Compiled == nil {
			t.Compiled = map[string]time.Time{}
		}
		t.Compiled[l.Parent] = l.At
	case isCompaction(l) && l.Span != "":
		if _, ok := t.Compiled[l.Span]; ok {
			t.compactions = append(t.compactions, l)
			break
		}
		if t.Idle == nil {
			t.Idle = map[string]journal.Line{}
		}
		t.Idle[l.Span] = l
	}
	t.forget(l.At)
	return Observation{Folders: out}
}

// isCompaction dice si un registro es un span de compactación. Los hay también sin
// compactar: solo gastó el que es padre de un LLM.compile, acabe bien o mal.
func isCompaction(l journal.Line) bool {
	return l.Name == "SessionCompaction.compact" || l.Name == "SessionCompaction.background"
}

// answeredFor es desde cuándo vale la carpeta de una respuesta. Una sesión que responde no
// se mueve hasta que acaba el paso en marcha, así que entonces solo vale desde que empezó
// la última llamada ya acabada: un movimiento posterior puede estar pendiente. Cero, si no
// vale para ninguna.
func answeredFor(l journal.Line) time.Time {
	if l.Attrs[answerIdle] == true || l.Attrs[answerGone] == true {
		return l.Start
	}
	return unstamp(text(l.Attrs, answerSince))
}

// movedBefore es la última vez que se movió alguna sesión antes de t; cero, si ninguna.
func (t *opencodeTranslator) movedBefore(at time.Time) (last time.Time) {
	for _, m := range t.Moves {
		if m.Before(at) {
			last = m
		}
	}
	return last
}

// forget olvida los spans que ya no van a encontrar al suyo, y los movimientos que ya no
// espera ninguna llamada, salvo el último.
func (t *opencodeTranslator) forget(now time.Time) {
	for len(t.Moves) > 1 && now.Sub(t.Moves[1]) > maxWait {
		t.Moves = t.Moves[1:]
	}
	for span, seen := range t.Compiled {
		if now.Sub(seen) > maxWait {
			delete(t.Compiled, span)
		}
	}
	for span, l := range t.Idle {
		if now.Sub(l.At) > maxWait {
			delete(t.Idle, span)
		}
	}
}

func (*opencodeTranslator) Call(l journal.Line) (*Call, string) {
	if l.Kind != journal.Call {
		return waitingLine(l)
	}
	a := l.Attrs
	session := text(a, "session.id")
	if session == "" || l.Trace == "" || l.Span == "" {
		return nil, malformedKey
	}
	id, err := event.ID(opencodeKind, l.Trace, l.Span)
	if err != nil {
		return nil, malformedKey
	}
	if l.End.IsZero() {
		return nil, malformedTime
	}
	input, okIn := integer(a, "gen_ai.usage.input_tokens")
	output, okOut := integer(a, "gen_ai.usage.output_tokens")
	if !okIn || !okOut {
		if a["error.type"] == true || a["effect.fiber.interrupted"] == true {
			return nil, "" // falló o se cortó antes de gastar
		}
		return nil, malformedTokens
	}
	read, _ := integer(a, "gen_ai.usage.cache_read.input_tokens")
	write, _ := integer(a, "gen_ai.usage.cache_creation.input_tokens")
	if read >= 0 && write >= 0 && input >= 0 && read+write > input {
		return nil, malformedCache
	}
	provider := text(a, "gen_ai.provider.name")
	return &Call{Line: l, Event: event.UsageEvent{
		EventID:    id,
		OccurredAt: l.End,
		Tool:       event.Tool{Kind: opencodeKind, Version: optional(text(l.Res, "service.version"))},
		Session:    event.Session{ExternalID: session},
		Provider:   event.Provider{Raw: provider},
		Model:      event.Model{Raw: text(a, "gen_ai.request.model")},
		Tokens:     event.Tokens{Input: input - read - write, Output: output, CacheRead: read, CacheWrite5M: write},
		Reported:   reported(provider, decimal(a, "opencode.usage.cost_usd")),
		Speed:      event.UsageEventSpeedStandard,
		DurationMs: elapsed(l),
	}}, ""
}

// reported es lo que opencode dice que cuesta, tal cual, también si es 0: el servidor
// decide si lo valora él (D29). Con Copilot, además los créditos (D101).
func reported(provider string, cost *float64) event.Reported {
	r := event.Reported{CostUSD: cost}
	if provider == "github-copilot" && cost != nil && *cost > 0 {
		credits := *cost * creditsPerUSD
		r.Credits = &credits
	}
	return r
}

// decimal es un atributo con decimales; nulo si no está o no es un número.
func decimal(m map[string]any, name string) *float64 {
	if f, err := strconv.ParseFloat(text(m, name), 64); err == nil {
		return &f
	}
	return nil
}

// elapsed es lo que duró un span.
func elapsed(l journal.Line) *int {
	ms := int(l.End.Sub(l.Start).Milliseconds())
	if l.Start.IsZero() || ms <= 0 {
		return nil
	}
	return &ms
}

// waitingLine es lo que espera en waiting_calls sin ser una llamada: una compactación, a
// que se sepa su gasto, o una respuesta del servicio, a la pasada en que se resta. Locate
// no lo deja salir: el uso de una compactación lo hace Finish.
func waitingLine(l journal.Line) (*Call, string) {
	if l.Name == malformedTotal {
		return nil, malformedTotal
	}
	id, at, err := waitingKey(l)
	if err != nil {
		return nil, malformedKey
	}
	return &Call{Line: l, Event: event.UsageEvent{
		EventID: id, OccurredAt: at, Tool: event.Tool{Kind: opencodeKind}, Session: event.Session{ExternalID: sessionOf(l)},
		Provider: event.Provider{Raw: opencodeKind}, Model: event.Model{Raw: opencodeKind}, Speed: event.UsageEventSpeedStandard,
	}}, ""
}

// waitingKey es con qué clave espera, y su hora. No es la de su uso: el ejecutor daría
// por hecho el que un corte dejó apuntado en el diario, y hay que volver a restar.
func waitingKey(l journal.Line) (id string, at time.Time, err error) {
	if l.Kind == journal.Session { // una por sesión
		id, err = event.ID(opencodeKind, "total", sessionOf(l))
		return id, l.Start, err
	}
	id, err = event.ID(opencodeKind, "compaction", l.Trace, l.Span)
	return id, l.End, err
}

// sessionOf es la sesión de una compactación o de una respuesta del servicio.
func sessionOf(l journal.Line) string {
	if l.Kind == journal.Session {
		return text(l.Attrs, answerSession)
	}
	return text(l.Attrs, "session.id")
}

// Locate: la carpeta que dice el servicio, que casi siempre se sabe después de la primera
// llamada de la sesión. Si después se ha movido alguna, hay que volver a preguntar.
func (t *opencodeTranslator) Locate(c Call, folders []Folder, now time.Time) Answer {
	switch {
	case c.Line.Kind == journal.Session:
		if at := c.Line.Start.Add(settleAfter); now.Before(at) {
			return Answer{Do: Wait, Again: at}
		}
		// Se llega aquí con el diario ya leído hasta el final: es el momento de restar.
		t.due = append(t.due, c.Line)
		return Answer{Do: Wait, Again: now}
	case isCompaction(c.Line):
		if c.Expired(now) { // su gasto sale en la siguiente
			return Answer{Do: Drop}
		}
		return Answer{Do: Wait}
	}
	at := c.Event.OccurredAt
	for _, f := range folders {
		if f.Agent == settledMark && !at.After(f.At) { // llega tarde: ya se contó sin saber que era ella
			return Answer{Do: Drop}
		}
	}
	started := c.Line.Start
	if started.IsZero() {
		started = at
	}
	moved := t.movedBefore(started)
	if f, ok := folderAt(folders, at, func(f Folder) bool { return f.Agent != settledMark && f.At.After(moved) }); ok {
		return Answer{Do: Send, Folder: f}
	}
	if !c.Expired(now) {
		return Answer{Do: Wait}
	}
	f, _ := folderAt(folders, at, func(f Folder) bool { return f.Agent != settledMark }) // la de antes de moverse
	return Answer{Do: Send, Folder: f}
}

// folderAt es la última carpeta que vale hasta t o, si no hay, la primera de después.
func folderAt(folders []Folder, t time.Time, ok func(Folder) bool) (Folder, bool) {
	if f, found := lastBefore(folders, t, ok); found {
		return f, true
	}
	if i := slices.IndexFunc(folders, ok); i >= 0 {
		return folders[i], true
	}
	return Folder{}, false
}
