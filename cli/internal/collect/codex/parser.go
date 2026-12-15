package codex

import (
	"context"
	"strings"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/event"
)

// El último consumo puede preceder a compacted y al propio turn_context.
// El cursor solo conserva turnos abiertos, nunca líneas del historial.
type state struct {
	Owner           header
	CurrentProvider string           `json:",omitempty"`
	Turns           map[string]*turn `json:",omitempty"`
}

type turn struct {
	Provider string       `json:",omitempty"`
	Context  *turnContext `json:",omitempty"`
	Human    bool
	Ordinary bool
	Pending  []call `json:",omitempty"`
}

type call struct {
	ID      string
	Model   string
	At      time.Time
	Tokens  event.Tokens
	Compact bool
}

type pass struct {
	ctx   context.Context
	env   collect.Env
	since time.Time
	batch collect.Batch
	seen  map[string]bool
}

type parser struct {
	*pass
	state
}

func (p *parser) turn(id string) *turn {
	if p.Turns == nil {
		p.Turns = make(map[string]*turn)
	}
	if p.Turns[id] == nil {
		p.Turns[id] = &turn{}
	}
	t := p.Turns[id]
	// Los ajustes pueden llegar entre task_started y turn_context. El primer
	// contexto o consumo fija el proveedor, incluso con llamadas pendientes.
	if t.Context == nil && len(t.Pending) == 0 {
		t.Provider = p.CurrentProvider
	}
	return t
}

func (p *parser) provider(t *turn) string {
	if t.Provider == "" {
		// Primera configuración del hilo o cursor de la revisión 1.
		return p.Owner.Provider
	}
	return t.Provider
}

func (p *parser) malformed(reason string) {
	p.batch.Read++
	p.batch.AddMalformed(reason)
}

func (p *parser) line(line []byte) error {
	r, ok := decode(line)
	if p.Owner.ID == "" {
		h, isHeader := r.Payload.(*header)
		if !ok || !isHeader || h.ID == "" || h.Provider == "" {
			return collect.FormatError("expected session_meta with id and model_provider")
		}
		p.Owner = *h
		return nil
	}
	if p.Owner.ThreadSource == "guardian_review" {
		return nil
	}
	if !ok {
		p.malformed("invalid_record")
		return nil
	}
	switch v := r.Payload.(type) {
	case *signal:
		if v.Type == "thread_settings_applied" {
			// Una bifurcación legacy puede incluir ajustes de sus antecesores.
			if v.Thread == p.Owner.ID && v.Settings != nil && v.Settings.Provider != "" {
				p.CurrentProvider = v.Settings.Provider
			}
			return nil
		}
		if v.Turn == "" {
			return nil
		}
		if v.Type == "task_started" {
			t := p.turn(v.Turn)
			if a := v.Attribution; a != nil {
				t.Human = a.Trigger == "composer" || a.Trigger == "edit_user_message"
			}
		} else {
			p.finish(v.Turn)
		}
	case *turnContext:
		if v.Turn != "" {
			t := p.turn(v.Turn)
			t.Context = v
			p.flush(t, false)
		}
	case *usage:
		return p.consume(v, r.Timestamp)
	case *compaction:
		for _, t := range p.Turns {
			for i := range t.Pending {
				if t.Pending[i].ID == v.Response {
					t.Pending[i].Compact = true
					p.flush(t, false)
					return nil
				}
			}
		}
	}
	return nil
}

func (p *parser) consume(v *usage, timestamp string) error {
	// Solo la primera cabecera identifica al dueño. La copia de un antecesor
	// conserva el response_id pero lleva la fecha de la bifurcación.
	if v.Thread != p.Owner.ID {
		if v.Thread == "" || p.Owner.Fork == "" {
			p.malformed("unexpected_thread")
		}
		return nil
	}
	if v.Turn == "" || v.Response == "" || strings.Contains(v.Response, event.Separator) {
		p.malformed("missing_or_invalid_id")
		return nil
	}
	at, err := time.Parse(time.RFC3339Nano, timestamp)
	if err != nil {
		p.malformed("invalid_timestamp")
		return nil
	}
	t := p.turn(v.Turn)
	// Solo Agent Host con Copilot ha mostrado escrituras sin duración.
	if v.Counts.Write > 0 && p.provider(t) != "vscode-proxy" {
		return collect.FormatError("unknown cache_write_input_tokens duration")
	}
	tokens, ok := v.Counts.tokens()
	if !ok {
		p.malformed("invalid_tokens")
		return nil
	}
	if p.seen[v.Response] {
		return nil
	}
	p.seen[v.Response] = true
	t.Pending = append(t.Pending, call{ID: v.Response, Model: v.Model, At: at.UTC(), Tokens: tokens})
	p.flush(t, false)
	return nil
}

func (p *parser) finish(id string) {
	if t := p.Turns[id]; t != nil {
		p.flush(t, true)
		delete(p.Turns, id)
	}
}

func (p *parser) flush(t *turn, closed bool) {
	for len(t.Pending) > 0 {
		c := t.Pending[0]
		if !closed && (t.Context == nil || (len(t.Pending) == 1 && !c.Compact)) {
			return
		}
		t.Pending = t.Pending[1:]
		p.emit(t, c)
		if !c.Compact {
			t.Ordinary = true
		}
	}
}

func (p *parser) emit(t *turn, c call) {
	if c.At.Before(p.since) {
		return
	}
	var tc turnContext
	if t.Context != nil {
		tc = *t.Context
	}
	model := c.Model
	if model == "" {
		model = tc.Model
	}
	if model == "" {
		p.malformed("missing_model")
		return
	}
	id, err := event.ID(Kind, c.ID)
	if err != nil {
		p.malformed("invalid_response_id")
		return
	}
	e := event.UsageEvent{
		Schema: event.SchemaVersion, EventID: id, OccurredAt: c.At, ParserRev: ParserRev,
		Tool: event.Tool{Kind: Kind}, Session: event.Session{ExternalID: p.Owner.ID},
		Provider: event.Provider{Raw: p.provider(t)}, Model: event.Model{Raw: model},
		Tokens: c.Tokens, Speed: "standard", Context: collect.ResolveContext(p.ctx, p.env, tc.CWD, "", c.At),
	}
	if p.Owner.Version != "" {
		e.Tool.Version = &p.Owner.Version
	}
	if p.Owner.ThreadSource == "subagent" && p.Owner.Source != nil {
		if parent := p.Owner.Source.Subagent.Spawn.Parent; parent != "" {
			e.Session.ParentExternalID = &parent
		}
	}
	switch {
	case c.Compact:
		e.Initiator = event.NewInitiator("compaction")
	case p.Owner.ThreadSource == "subagent":
		e.Initiator = event.NewInitiator("subagent")
	case t.Human && !t.Ordinary:
		e.Initiator = event.NewInitiator("user")
	case t.Human:
		e.Initiator = event.NewInitiator("agent")
	}
	switch tc.Effort {
	case "low", "medium", "high", "max":
		e.Effort = event.NewEffort(tc.Effort)
	}
	p.batch.Read++
	p.batch.Events = append(p.batch.Events, e)
}
