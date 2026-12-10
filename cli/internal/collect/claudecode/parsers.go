package claudecode

import (
	"encoding/json"
	"fmt"

	"github.com/hiberus-industria/forge/cli/internal/event"
)

// mainState es lo que el transcript principal arrastra entre pasadas para el
// initiator (D89): la respuesta a un mensaje de la persona puede escribirse
// en la pasada siguiente.
type mainState struct {
	// OriginSeen: alguna línea user trajo origin. Sin origin (versiones
	// anteriores a 2.1.304 o modo -p) el initiator es nulo.
	OriginSeen bool `json:"originSeen,omitempty"`
	// Pending: hay un mensaje de la persona sin respuesta todavía.
	Pending bool `json:"pending,omitempty"`
}

// mainParser lee <sesión>.jsonl.
type mainParser struct {
	t  *translator
	st mainState
}

func (p *mainParser) Begin(raw json.RawMessage) error {
	p.st = mainState{}
	return unmarshalState(raw, &p.st)
}

func (p *mainParser) End() (json.RawMessage, error) { return marshalState(p.st) }

func (p *mainParser) Line(raw []byte) error {
	l, typ, ok := decode(raw)
	if !ok {
		p.t.badLine(typ, false)
		return nil
	}
	switch typ {
	case typeUser:
		p.user(&l)
	case typeAssistant:
		p.assistant(&l)
	}
	return nil
}

// user aplica la regla de turnos: solo origin.kind = human, que no sea meta
// ni resumen de compactación, abre turno. peer, task-notification y
// coordinator no son mensajes de la persona.
func (p *mainParser) user(l *line) {
	if l.Origin == nil {
		return
	}
	p.st.OriginSeen = true
	if l.Origin.Kind == originHuman && !l.IsMeta && !l.IsCompactSummary {
		p.st.Pending = true
	}
}

func (p *mainParser) assistant(l *line) {
	if l.Message != nil && l.Message.Model == synthetic {
		return // error de API con uso 0 (D57)
	}
	var initiator *event.UsageEventInitiator
	switch {
	case p.st.Pending:
		initiator = event.NewInitiator("user")
		p.st.Pending = false
	case p.st.OriginSeen:
		initiator = event.NewInitiator("agent")
	}
	p.t.assistant(l, initiator)
}

// subagentParser lee subagents/agent-*.jsonl: todo es del subagente, con el
// sessionId de la sesión padre (D109).
type subagentParser struct{ t *translator }

func (p *subagentParser) Begin(json.RawMessage) error   { return nil }
func (p *subagentParser) End() (json.RawMessage, error) { return nil, nil }

func (p *subagentParser) Line(raw []byte) error {
	l, typ, ok := decode(raw)
	if !ok {
		p.t.badLine(typ, false)
		return nil
	}
	if typ == typeAssistant && (l.Message == nil || l.Message.Model != synthetic) {
		p.t.assistant(&l, event.NewInitiator("subagent"))
	}
	return nil
}

// assistant traduce una línea assistant: eventId por message.id, sin
// sessionId ni requestId (D57).
func (t *translator) assistant(l *line, initiator *event.UsageEventInitiator) {
	at, ok := t.occurred(l)
	if !ok {
		return
	}
	if l.Message == nil || l.Message.ID == "" {
		t.malformed(malformedMessageID)
		return
	}
	t.emit(l, at, call{
		key:       []string{l.Message.ID},
		model:     l.Message.Model,
		usage:     l.Message.Usage,
		requestID: l.RequestID,
		effort:    effort(l.Effort),
		initiator: initiator,
	})
}

// callsState une el envío y la respuesta de cada llamada de model-calls
// entre pasadas: envío → línea user meta → respuesta, por parentUuid.
type callsState struct {
	// Sent: uuid de la línea de envío → modelo.
	Sent map[string]string `json:"sent,omitempty"`
	// Meta: uuid de la línea user meta → parentUuid (el envío).
	Meta map[string]string `json:"meta,omitempty"`
}

// maxPending acota los envíos sin respuesta que se recuerdan (llamadas
// abortadas sin línea de respuesta).
const maxPending = 64

// callsParser lee subagents/model-calls/calls.jsonl.record (D107). Solo
// attachment.source, sent.model, came.requestId, came.isAborted y came.usage.
type callsParser struct {
	t  *translator
	st callsState
}

func (p *callsParser) Begin(raw json.RawMessage) error {
	p.st = callsState{}
	if err := unmarshalState(raw, &p.st); err != nil {
		return err
	}
	if p.st.Sent == nil {
		p.st.Sent = map[string]string{}
	}
	if p.st.Meta == nil {
		p.st.Meta = map[string]string{}
	}
	return nil
}

func (p *callsParser) End() (json.RawMessage, error) {
	trim(p.st.Sent)
	trim(p.st.Meta)
	if len(p.st.Sent) == 0 && len(p.st.Meta) == 0 {
		return nil, nil
	}
	return marshalState(p.st)
}

func (p *callsParser) Line(raw []byte) error {
	l, typ, ok := decode(raw)
	if !ok {
		p.t.badLine(typ, true)
		return nil
	}
	switch {
	case typ == typeUser && l.IsMeta && l.UUID != "":
		p.st.Meta[l.UUID] = l.ParentUUID
	case typ == typeAttachment && l.Attachment != nil && l.Attachment.Type == modelCall:
		a := l.Attachment
		if a.Sent != nil && l.UUID != "" {
			p.st.Sent[l.UUID] = a.Sent.Model
		}
		if a.Came != nil {
			p.came(&l)
		}
	}
	return nil
}

// model busca el envío de una respuesta por la cadena de parentUuid.
func (p *callsParser) model(parent string) (string, bool) {
	if m, ok := p.st.Sent[parent]; ok {
		delete(p.st.Sent, parent)
		return m, true
	}
	if sentUUID, ok := p.st.Meta[parent]; ok {
		delete(p.st.Meta, parent)
		if m, ok := p.st.Sent[sentUUID]; ok {
			delete(p.st.Sent, sentUUID)
			return m, true
		}
	}
	return "", false
}

func (p *callsParser) came(l *line) {
	c := l.Attachment.Came
	model, paired := p.model(l.ParentUUID)
	at, ok := p.t.occurred(l)
	if !ok {
		return
	}
	u := c.Usage
	if u == nil || (c.IsAborted && zeroUsage(u)) {
		return // respuesta sin uso: no hay coste que recuperar
	}
	if c.RequestID == "" {
		p.t.malformed(malformedRequestID)
		return
	}
	if !paired {
		p.t.malformed(malformedUnpairedCal)
		return
	}
	initiator := event.NewInitiator("agent") // otro source: anotado en 04 para revisarlo
	if l.Attachment.Source == sourceCompact {
		initiator = event.NewInitiator("compaction")
	}
	p.t.emit(l, at, call{
		key:       []string{modelCall, c.RequestID},
		model:     model,
		usage:     u,
		requestID: c.RequestID,
		initiator: initiator,
	})
}

func zeroUsage(u *usage) bool {
	n := u.CacheRead
	for _, v := range []*int{u.InputTokens, u.OutputTokens, u.CacheCreation} {
		if v != nil {
			n += *v
		}
	}
	return n == 0
}

// trim olvida entradas si hay demasiadas (no se sabe su orden: se vacía).
func trim(m map[string]string) {
	if len(m) > maxPending {
		clear(m)
	}
}

// unmarshalState lee el estado guardado. Un estado ilegible (de otra
// revisión del parser) se descarta: como mucho, un initiator de esa pasada
// sale como agent en vez de user.
func unmarshalState(raw json.RawMessage, v any) error {
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, v)
	}
	return nil
}

func marshalState(v any) (json.RawMessage, error) {
	raw, err := json.Marshal(v)
	if err != nil {
		return nil, fmt.Errorf("encode claude parser state: %w", err)
	}
	if string(raw) == "{}" {
		return nil, nil
	}
	return raw, nil
}
