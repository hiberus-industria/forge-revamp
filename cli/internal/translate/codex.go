package translate

import (
	"slices"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/journal"
)

const codexKind = "codex"

// codex envía los tokens en un log que solo dice su conversación, y la carpeta en un
// span que solo dice su turno. Los une otro span, que dice las dos cosas; la llamada
// toma la carpeta del que contiene su hora (12-telemetry.md § Carpeta, repo y rama).
var codex = Tool{
	Source: codexKind, Kinds: []string{codexKind}, Rev: 1,
	New: func() Translator { return &codexTranslator{} },
}

type codexTranslator struct {
	// Turns es la conversación de cada turno, y Loose, las carpetas de turnos cuya
	// conversación no se sabe aún.
	Turns map[string]codexTurn `json:"turns,omitempty"`
	Loose []codexLoose         `json:"loose,omitempty"`
}

type codexTurn struct {
	Conversation string    `json:"conversation"`
	Seen         time.Time `json:"seen"`
}

type codexLoose struct {
	Turn   string    `json:"turn"`
	Folder Folder    `json:"folder"`
	Seen   time.Time `json:"seen"`
}

func (*codexTranslator) Kind(journal.Line) string { return codexKind }

func (t *codexTranslator) Observe(l journal.Line) Observation {
	var out []Folder
	switch l.Name {
	case "run_sampling_request":
		turn := text(l.Attrs, "turn_id")
		f := Folder{At: l.Start, Until: l.End, Path: text(l.Attrs, "cwd")}
		if turn == "" || f.Path == "" {
			break
		}
		if known, ok := t.Turns[turn]; ok {
			f.Session = known.Conversation
			out = append(out, f)
		} else {
			t.Loose = append(t.Loose, codexLoose{Turn: turn, Folder: f, Seen: l.At})
		}
	case "codex.sampling", "codex.compaction":
		conversation := text(l.Attrs, "conversation.id")
		if conversation == "" {
			break
		}
		if l.Name == "codex.compaction" { // no dice dónde: vale la carpeta anterior
			out = append(out, Folder{Session: conversation, At: l.Start, Until: l.End})
		}
		out = append(out, t.learn(text(l.Attrs, "turn.id"), conversation, l.At)...)
	}
	t.forget(l.At)
	return Observation{Folders: out}
}

// learn apunta de qué conversación es un turno y devuelve sus carpetas que esperaban a
// saberlo.
func (t *codexTranslator) learn(turn, conversation string, now time.Time) []Folder {
	if turn == "" {
		return nil
	}
	if t.Turns == nil {
		t.Turns = map[string]codexTurn{}
	}
	t.Turns[turn] = codexTurn{Conversation: conversation, Seen: now}
	var out []Folder
	t.Loose = slices.DeleteFunc(t.Loose, func(l codexLoose) bool {
		if l.Turn != turn {
			return false
		}
		l.Folder.Session = conversation
		out = append(out, l.Folder)
		return true
	})
	return out
}

// forget olvida lo que ya no puede servir: ninguna llamada espera tanto.
func (t *codexTranslator) forget(now time.Time) {
	for turn, k := range t.Turns {
		if now.Sub(k.Seen) > maxWait {
			delete(t.Turns, turn)
		}
	}
	t.Loose = slices.DeleteFunc(t.Loose, func(l codexLoose) bool { return now.Sub(l.Seen) > maxWait })
}

func (*codexTranslator) Call(l journal.Line) (*Call, string) {
	a := l.Attrs
	conversation := text(a, "conversation.id")
	if conversation == "" {
		return nil, malformedKey
	}
	at, ok := eventTime(l)
	if !ok {
		return nil, malformedTime
	}
	input, okIn := integer(a, "input_token_count")
	output, okOut := integer(a, "output_token_count")
	if !okIn || !okOut {
		return nil, malformedTokens
	}
	// No da un id propio: la clave se forma con lo que la distingue, tal como llega.
	id, err := event.ID(codexKind, conversation, text(a, "event.timestamp"), text(a, "input_token_count"), text(a, "output_token_count"))
	if err != nil {
		return nil, malformedKey
	}
	read, _ := integer(a, "cached_token_count")
	write, _ := integer(a, "cache_write_token_count")
	if read >= 0 && write >= 0 && input >= 0 && read+write > input {
		return nil, malformedCache
	}
	// En la terminal va con la cuenta de cada persona; en VS Code, con Copilot (D213).
	provider := "openai"
	if text(l.Res, "service.namespace") == vscodeNamespace {
		provider = "github-copilot"
	}
	return &Call{Line: l, Event: event.UsageEvent{
		EventID:    id,
		OccurredAt: at,
		Tool:       event.Tool{Kind: codexKind, Version: optional(text(a, "app.version"))},
		Session:    event.Session{ExternalID: conversation},
		Provider:   event.Provider{Raw: provider},
		Model:      event.Model{Raw: text(a, "model")},
		Tokens:     event.Tokens{Input: input - read - write, Output: output, CacheRead: read, CacheWrite5M: write},
		Speed:      event.UsageEventSpeedStandard,
		Effort:     effort(text(a, "model_reasoning_effort")),
	}}, ""
}

// clockStep es la precisión de la hora de los logs: la de los spans es mayor.
const clockStep = time.Millisecond

// Locate: la carpeta del span que contiene la llamada, que no llega hasta que acaban
// sus herramientas. En una compactación, la anterior de su conversación.
func (*codexTranslator) Locate(c Call, folders []Folder, now time.Time) Answer {
	hasPath := func(f Folder) bool { return f.Path != "" }
	t := c.Event.OccurredAt
	around, inside := lastBefore(folders, t.Add(clockStep), func(f Folder) bool { return !t.After(f.Until) })
	if inside && hasPath(around) {
		return Answer{Do: Send, Folder: around}
	}
	if inside || c.Expired(now) {
		if f, ok := lastBefore(folders, t, hasPath); ok {
			return Answer{Do: Send, Folder: f}
		}
	}
	if c.Expired(now) {
		return Answer{Do: Send}
	}
	return Answer{Do: Wait}
}
