package translate

import (
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/event"
)

// Lo que necesita la comparación con cli/internal/collect, que va en otro paquete: collect
// importa este.
var (
	FixtureDir = fixtureDir
	Cases      = cases
)

const (
	CopilotSource = copilotSource
	NanoPerCredit = nanoPerCredit
)

// ClaudeUses son los usos de un caso de Claude Code que también están en sus
// transcripts. No llegan a ellos los títulos, las sugerencias ni lo que se cortó a mitad,
// que por telemetría sale estimado.
func ClaudeUses(t *testing.T, name string) []event.UsageEvent {
	h := newHarness(t)
	lines := fixture(t, claudeKind, name)
	h.replay(lines)
	h.pass(claudeCode)
	onlyHere := map[string]bool{} // por eventId
	for _, l := range lines {
		if q := text(l.Attrs, "query_source"); q == "prompt_suggestion" || q == "generate_session_title" {
			c, _ := (&claudeTranslator{}).Call(l)
			onlyHere[c.Event.EventID] = true
		}
	}
	var out []event.UsageEvent
	for _, e := range h.send() {
		if !onlyHere[e.EventID] && !e.Estimated {
			out = append(out, e)
		}
	}
	return out
}

// CopilotUses son los usos de un caso de Copilot CLI.
func CopilotUses(t *testing.T, name string) []event.UsageEvent {
	h := newHarness(t)
	h.replay(fixture(t, copilotSource, name))
	h.pass(copilot)
	h.now = h.now.Add(maxWait)
	h.pass(copilot)
	return h.send()
}
