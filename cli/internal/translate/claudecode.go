package translate

import (
	"time"

	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/journal"
)

const (
	claudeKind = "claude_code"
	// anthropic es el proveedor de lo que va con la cuenta de Claude de la persona.
	anthropic = "anthropic"
)

// claudeCode envía cada llamada en un log api_request, con la caché aparte de la
// entrada y la escritura separada por duración (04-acl.md § Claude Code). La carpeta la
// dan sus hooks.
var claudeCode = Tool{
	Source: claudeKind, Kinds: []string{claudeKind}, Rev: 1,
	New: func() Translator { return &claudeTranslator{} },
}

type claudeTranslator struct {
	Sequence sequence `json:"sequence"`
}

func (*claudeTranslator) Kind(journal.Line) string { return claudeKind }

func (t *claudeTranslator) Observe(l journal.Line) Observation {
	if l.Kind == journal.Folder {
		return Observation{Folders: []Folder{noticed(l)}}
	}
	n, ok := integer(l.Attrs, "event.sequence")
	if !ok {
		return Observation{}
	}
	return Observation{Missing: t.Sequence.see(text(l.Attrs, "session.id"), n, signalTime(l), l.At)}
}

func (*claudeTranslator) Call(l journal.Line) (*Call, string) {
	a := l.Attrs
	session, request, agent := text(a, "session.id"), text(a, "request_id"), text(a, "agent_id")
	if session == "" || request == "" {
		return nil, malformedKey
	}
	id, err := event.ID(claudeKind, session, request)
	if err != nil {
		return nil, malformedKey
	}
	at, ok := eventTime(l)
	if !ok {
		return nil, malformedTime
	}
	input, okIn := integer(a, "input_tokens")
	output, okOut := integer(a, "output_tokens")
	if !okIn || !okOut {
		return nil, malformedTokens
	}
	read, _ := integer(a, "cache_read_tokens")
	write5m, _ := integer(a, "cache_creation_5m_tokens")
	write1h, _ := integer(a, "cache_creation_1h_tokens")
	initiator := "agent"
	switch {
	case text(a, "query_source") == "compact":
		initiator = "compaction"
	case agent != "":
		initiator = "subagent"
	}
	speed := event.UsageEventSpeedStandard
	if text(a, "speed") == "fast" {
		speed = event.UsageEventSpeedFast
	}
	provider := anthropic
	if payer, ok := vscodePayer(l); ok {
		provider = payer
	}
	return &Call{Agent: agent, Line: l, Event: event.UsageEvent{
		EventID:    id,
		OccurredAt: at,
		Tool:       event.Tool{Kind: claudeKind, Version: optional(text(l.Res, "service.version"))},
		Session:    event.Session{ExternalID: session},
		Provider:   event.Provider{Raw: provider},
		Model:      event.Model{Raw: text(a, "model")},
		Tokens:     event.Tokens{Input: input, Output: output, CacheRead: read, CacheWrite5M: write5m, CacheWrite1H: write1h},
		Speed:      speed,
		Initiator:  event.NewInitiator(initiator),
		Effort:     effort(text(a, "effort")),
		// El coste que calcula la herramienta no se usa: sale de los tokens (D81).
		ContextLimit: positive(a, "context_window_size"),
		DurationMs:   positive(a, "duration_ms"),
		// Cortada a mitad: la salida es la que calcula la herramienta.
		Estimated: text(a, "request_status") != "",
	}}, ""
}

// Locate: la del último aviso anterior a la llamada; el de su subagente, si lo hay,
// que puede trabajar en su propio worktree.
func (*claudeTranslator) Locate(c Call, folders []Folder, now time.Time) Answer {
	agents := []string{c.Agent}
	if c.Agent != "" {
		agents = append(agents, "")
	}
	for _, agent := range agents {
		if f, ok := lastBefore(folders, c.Event.OccurredAt, func(f Folder) bool { return f.Agent == agent }); ok {
			return Answer{Do: Send, Folder: f}
		}
	}
	// Solo hay avisos posteriores: el primero es el más cercano.
	for _, agent := range agents {
		for _, f := range folders {
			if f.Agent == agent {
				return Answer{Do: Send, Folder: f}
			}
		}
	}
	if c.Expired(now) {
		return Answer{Do: Send}
	}
	return Answer{Do: Wait}
}
