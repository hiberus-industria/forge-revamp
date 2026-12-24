package translate

import (
	"encoding/json"
	"fmt"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/journal"
)

// daemonProcess es quien escribe en el diario los usos ya traducidos.
const daemonProcess = "daemon"

// note es lo que el diario apuntó de un uso: el contexto de la primera vez, que no se
// corrige (D114), y la revisión y las medidas de la última.
type note struct {
	context  *event.Context
	rev      int
	measures json.RawMessage
	// done: ya ha salido en esta lectura.
	done bool
}

// notes son los apuntes de los usos de una herramienta. Puede haber los de 30 días:
// los contextos, que se repiten mucho, se comparten.
type notes struct {
	byEvent  map[string]note
	contexts map[contextKey]*event.Context
	// end es hasta dónde se ha leído.
	end journal.Position
}

type contextKey struct{ path, kind, repo, branch string }

// loadNotes lee los apuntes de una herramienta desde una posición o, con since, desde
// un día.
func loadNotes(dir, source string, from journal.Position, since time.Time) (*notes, error) {
	n := &notes{byEvent: map[string]note{}, contexts: map[contextKey]*event.Context{}}
	r := journal.NewReader(dir, from, since).Only(daemonProcess)
	defer r.Close()
	for r.Next() {
		if l := r.Line(); l.Kind == journal.Usage && l.Source == source && l.Use != nil {
			n.add(*l.Use)
		}
	}
	n.end = r.Position()
	return n, r.Err()
}

func (n *notes) add(u journal.Use) {
	e, ok := n.byEvent[u.Event]
	if !ok {
		e.context = n.share(contextOf(u))
	}
	e.rev, e.measures = u.Rev, u.Measures
	n.byEvent[u.Event] = e
}

func (n *notes) share(c event.Context) *event.Context {
	value := func(s *string) string {
		if s == nil {
			return ""
		}
		return *s
	}
	k := contextKey{path: value(c.Path), kind: value(pathKind(c)), repo: value(c.Repo), branch: value(c.Branch)}
	if n.contexts[k] == nil {
		n.contexts[k] = &c
	}
	return n.contexts[k]
}

// last es lo último que se apuntó de un uso: la revisión y las medidas.
func (n *notes) last(id string) (rev int, measures json.RawMessage, ok bool) {
	e, ok := n.byEvent[id]
	return e.rev, e.measures, ok
}

// sent marca que un uso ya ha salido.
func (n *notes) sent(id string) {
	e := n.byEvent[id]
	e.done = true
	n.byEvent[id] = e
}

func contextOf(u journal.Use) event.Context {
	c := event.Context{Path: u.Path, Repo: u.Repo, Branch: u.Branch}
	if u.PathKind != nil {
		c.PathKind = event.NewPathKind(*u.PathKind)
	}
	return c
}

func pathKind(c event.Context) *string {
	if c.PathKind == nil {
		return nil
	}
	s, _ := c.PathKind.Value.(string)
	return optional(s)
}

// useOf es el apunte de un uso.
func useOf(e event.UsageEvent, withMeasures bool) (journal.Use, error) {
	u := journal.Use{
		Event: e.EventID, Rev: e.ParserRev,
		Path: e.Context.Path, PathKind: pathKind(e.Context), Repo: e.Context.Repo, Branch: e.Context.Branch,
	}
	if withMeasures {
		raw, err := json.Marshal(measuresOf(e))
		if err != nil {
			return journal.Use{}, fmt.Errorf("encode measures: %w", err)
		}
		u.Measures = raw
	}
	return u, nil
}

// measures es lo único de un uso que una revisión mayor puede cambiar (D114).
type measures struct {
	Model        event.Model                  `json:"model"`
	Tokens       event.Tokens                 `json:"tokens"`
	Reported     event.Reported               `json:"reported"`
	Speed        event.UsageEventSpeed        `json:"speed"`
	DurationMs   event.UsageEventDurationMs   `json:"durationMs"`
	Initiator    *event.UsageEventInitiator   `json:"initiator"`
	Effort       *event.UsageEventEffort      `json:"effort"`
	ContextLimit event.UsageEventContextLimit `json:"contextLimit"`
	Estimated    bool                         `json:"estimated"`
}

func measuresOf(e event.UsageEvent) measures {
	return measures{
		Model: e.Model, Tokens: e.Tokens, Reported: e.Reported, Speed: e.Speed, DurationMs: e.DurationMs,
		Initiator: e.Initiator, Effort: e.Effort, ContextLimit: e.ContextLimit, Estimated: e.Estimated,
	}
}
