package translate

import (
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/journal"
	"github.com/hiberus-industria/forge/cli/internal/translate/signals"
)

const (
	copilotSource     = "copilot"
	copilotCLIKind    = "copilot_cli"
	copilotVSCodeKind = "copilot_vscode"
	// localService es el service.name del agente Local de VS Code.
	localService = "copilot-chat"
	// personalKey es el proveedor de una llamada con una clave de la persona de la que no
	// se sabe más.
	personalKey = "personal-key"
	// nanoPerCredit: 1 crédito son 1e9 nano AIU.
	nanoPerCredit = 1e9
)

// copilot son Copilot CLI, que escribe en un fichero, y los agentes Copilot y Local de VS
// Code, que envían al receptor. Los tres mandan los mismos spans (04-acl.md § Copilot).
var copilot = Copilot(copilotIdle)

// Copilot es esa herramienta, con lo que espera para vaciar el fichero de Copilot CLI: la
// batería de tools/otlp-viability lo acorta.
func Copilot(idle time.Duration) Tool {
	return Tool{
		Source: copilotSource, Kinds: []string{copilotCLIKind, copilotVSCodeKind}, Rev: 1,
		New: func() Translator { return &copilotTranslator{idle: idle} },
	}
}

type copilotTranslator struct {
	idle time.Duration
	// Port son las conversaciones del agente Copilot de VS Code que cuenta el puerto, y
	// cuándo fue la última llamada.
	Port map[string]time.Time `json:"port,omitempty"`
	// Copies son los spans de VS Code que han llegado por el fichero.
	Copies map[string]copilotCopy `json:"copies,omitempty"`
	// Traces son las respuestas del agente Local.
	Traces map[string]copilotTrace `json:"traces,omitempty"`
}

type copilotCopy struct {
	Seen time.Time `json:"seen"`
	// Port: después ha llegado el mismo span por el puerto. Comparten clave, así que la que
	// espera vale por las dos.
	Port bool `json:"port,omitempty"`
}

type copilotTrace struct {
	Seen time.Time `json:"seen"`
	// Sessions son las conversaciones de sus llamadas.
	Sessions []string `json:"sessions"`
}

// copilotMemory es lo que se recuerda un span: más de lo que espera una llamada.
const copilotMemory = 2 * maxWait

func isLocal(l journal.Line) bool { return text(l.Res, "service.name") == localService }

func (*copilotTranslator) Kind(l journal.Line) string {
	if isLocal(l) || text(l.Res, "service.namespace") == vscodeNamespace {
		return copilotVSCodeKind
	}
	return copilotCLIKind
}

func (t *copilotTranslator) Observe(l journal.Line) Observation {
	switch {
	case l.Kind == journal.Folder:
		return Observation{Folders: []Folder{noticed(l)}}
	case l.Kind == journal.Call:
		t.see(l)
	case l.Kind == journal.Work && isLocal(l):
		return Observation{Folders: t.answered(l)}
	}
	return Observation{}
}

// see recuerda de una llamada lo que hará falta después.
func (t *copilotTranslator) see(l journal.Line) {
	t.forget(l.At)
	session := text(l.Attrs, "gen_ai.conversation.id")
	switch {
	case mayBeCopy(l):
		if t.Copies == nil {
			t.Copies = map[string]copilotCopy{}
		}
		c := t.Copies[spanKey(l)] // el fichero puede leerse dos veces
		c.Seen = l.At
		t.Copies[spanKey(l)] = c
	case l.Origin == journal.Port && !isLocal(l):
		if c, ok := t.Copies[spanKey(l)]; ok {
			c.Port = true
			t.Copies[spanKey(l)] = c
		}
		if c, _ := t.Call(l); c != nil {
			if t.Port == nil {
				t.Port = map[string]time.Time{}
			}
			t.Port[session] = l.At
		}
	}
	if isLocal(l) && l.Trace != "" && session != "" {
		if t.Traces == nil {
			t.Traces = map[string]copilotTrace{}
		}
		tr := t.Traces[l.Trace]
		tr.Seen = l.At
		if !slices.Contains(tr.Sessions, session) {
			tr.Sessions = append(tr.Sessions, session)
		}
		t.Traces[l.Trace] = tr
	}
}

// answered es dónde trabajó una respuesta del agente Local: su span solo dice el repo y la
// rama. Va a la conversación del span y a las de las llamadas de su traza, que pueden
// llevar otra: al compactar, la extensión pone el id de la sesión de VS Code.
func (t *copilotTranslator) answered(l journal.Line) []Folder {
	repo := text(l.Attrs, "github.copilot.git.repository")
	if strings.Count(repo, "/") == 1 { // owner/name
		repo = "github.com/" + repo
	}
	sessions := slices.Clone(t.Traces[l.Trace].Sessions)
	if s := text(l.Attrs, "gen_ai.conversation.id"); s != "" && !slices.Contains(sessions, s) {
		sessions = append(sessions, s)
	}
	out := make([]Folder, len(sessions))
	for i, s := range sessions {
		out[i] = Folder{Session: s, At: l.Start, Until: l.End, Repo: repo, Branch: text(l.Attrs, "github.copilot.git.branch")}
	}
	return out
}

func (t *copilotTranslator) forget(now time.Time) {
	for s, seen := range t.Port {
		if now.Sub(seen) > folderLife {
			delete(t.Port, s)
		}
	}
	for s, c := range t.Copies {
		life := copilotMemory
		if c.Port { // tras días con el equipo apagado, esto corre antes de mirar la que espera
			life = folderLife
		}
		if now.Sub(c.Seen) > life {
			delete(t.Copies, s)
		}
	}
	for s, tr := range t.Traces {
		if now.Sub(tr.Seen) > copilotMemory {
			delete(t.Traces, s)
		}
	}
}

func spanKey(l journal.Line) string { return l.Trace + "/" + l.Span }

// mayBeCopy dice si un span puede ser copia de otro: VS Code hereda la variable de Copilot
// CLI, y escribe en su fichero lo que ya envía por el puerto.
func mayBeCopy(l journal.Line) bool {
	return l.Origin == journal.File && (*copilotTranslator)(nil).Kind(l) == copilotVSCodeKind
}

func (t *copilotTranslator) Call(l journal.Line) (*Call, string) {
	a := l.Attrs
	request := text(a, "gen_ai.agent.name") // solo del agente Local
	if request == signals.EditSuggestion {
		return nil, "" // sin coste
	}
	credits, paid := copilotCredits(a)
	if paid && credits == 0 {
		return nil, "" // auxiliar, o de un modelo incluido
	}
	input, okIn := integer(a, "gen_ai.usage.input_tokens")
	output, okOut := integer(a, "gen_ai.usage.output_tokens")
	if !okIn && !okOut && (a["error.type"] != nil || a["gen_ai.response.finish_reasons"] != nil) {
		return nil, "" // falló o se cortó
	}
	session, provider := text(a, "gen_ai.conversation.id"), copilotProvider(a, paid)
	if session == "" && provider != githubCopilot {
		return nil, "" // Forge no la registra (D58), y el agente Local a veces no la sabe
	}
	if session == "" || l.Trace == "" || l.Span == "" {
		return nil, malformedKey
	}
	kind := t.Kind(l)
	id, err := event.ID(kind, l.Trace, l.Span)
	if err != nil {
		return nil, malformedKey
	}
	if l.End.IsZero() {
		return nil, malformedTime
	}
	if !okIn || !okOut {
		return nil, malformedTokens
	}
	read, _ := integer(a, "gen_ai.usage.cache_read.input_tokens")
	write, ok := integer(a, "gen_ai.usage.cache_write.input_tokens")
	if !ok {
		write, _ = integer(a, "gen_ai.usage.cache_creation.input_tokens") // el agente Local
	}
	if read >= 0 && write >= 0 && input >= 0 && read+write > input {
		return nil, malformedCache
	}
	level := text(a, "gen_ai.request.reasoning.level")
	if level == "" {
		level = text(a, "copilot_chat.request.options") // el agente Local
	}
	e := event.UsageEvent{
		EventID:    id,
		OccurredAt: l.End,
		Tool:       event.Tool{Kind: kind, Version: optional(text(l.Res, "service.version"))},
		Session:    event.Session{ExternalID: session, ParentExternalID: optional(text(a, "copilot_chat.parent_chat_session_id"))},
		Provider:   event.Provider{Raw: provider},
		Model:      event.Model{Raw: text(a, "gen_ai.request.model")},
		Tokens:     event.Tokens{Input: input - read - write, Output: output, CacheRead: read, CacheWrite5M: write},
		Speed:      event.UsageEventSpeedStandard,
		Initiator:  copilotInitiator(l, request),
		Effort:     effort(level),
	}
	if paid {
		e.Reported.Credits = &credits
	}
	if ms := int(l.End.Sub(l.Start).Milliseconds()); ms > 0 && !l.Start.IsZero() {
		e.DurationMs = &ms
	}
	return &Call{Line: l, Event: e}, ""
}

// copilotCredits son los créditos que dice GitHub que cuesta una llamada; false si no los
// dice.
func copilotCredits(a map[string]any) (credits float64, ok bool) {
	for _, name := range []string{"github.copilot.nano_aiu", "copilot_chat.copilot_usage_nano_aiu"} {
		if nano, err := strconv.ParseFloat(text(a, name), 64); err == nil {
			return nano / nanoPerCredit, true
		}
	}
	return 0, false
}

// copilotProvider es de quién es una llamada: la misma regla en la terminal y en los
// agentes Copilot y Local (04-acl.md § Copilot). Los créditos solo los cobra GitHub, diga
// lo que diga el proveedor. Sin ellos, otro proveedor o un servidor a la vista son una
// clave de la persona.
func copilotProvider(a map[string]any, paid bool) string {
	switch provider := text(a, "gen_ai.provider.name"); {
	case paid:
		return githubCopilot
	case provider != "" && provider != "github":
		return provider
	case a["server.address"] != nil:
		return personalKey
	}
	return githubCopilot
}

func copilotInitiator(l journal.Line, request string) *event.UsageEventInitiator {
	a := l.Attrs
	switch who := text(a, "github.copilot.initiator"); {
	case text(a, "github.copilot.request.type") == "compaction", request == signals.Compaction:
		return event.NewInitiator("compaction")
	case who == "sub-agent", request == signals.Subagent, request == signals.SearchSubagent, request == signals.ExecutionSubagent:
		return event.NewInitiator("subagent")
	case who == "user", who == "agent", isLocal(l):
		return event.NewInitiator("agent")
	}
	return nil
}

// Locate: la del primer aviso posterior a la llamada, que salta al acabar la respuesta. En
// el agente Local, si no ha llegado ninguno, vale el repo y la rama del span de la
// respuesta que la contiene.
func (t *copilotTranslator) Locate(c Call, folders []Folder, now time.Time) Answer {
	if mayBeCopy(c.Line) && !t.Copies[spanKey(c.Line)].Port {
		// Nunca antes de una pasada: la del puerto puede llegar después. Y si es este mismo
		// span y ya espera su carpeta, descartar la copia la borraría: comparten clave.
		if !now.After(c.SeenAt) {
			return Answer{Do: Wait, Again: now}
		}
		if _, ok := t.Port[c.Event.Session.ExternalID]; ok {
			return Answer{Do: Drop}
		}
	}
	if !isLocal(c.Line) { // el span de una respuesta del Local no dice la carpeta de las demás
		folders = slices.DeleteFunc(slices.Clone(folders), func(f Folder) bool { return f.Path == "" })
	}
	at := c.Event.OccurredAt
	for _, f := range folders {
		if f.Path != "" && !f.At.Before(at) {
			return Answer{Do: Send, Folder: f}
		}
	}
	if f, ok := lastBefore(folders, at, func(f Folder) bool { return !f.Until.IsZero() && !at.After(f.Until) }); ok {
		return Answer{Do: Send, Folder: f}
	}
	if !c.Expired(now) {
		return Answer{Do: Wait}
	}
	f, _ := lastBefore(folders, at, func(Folder) bool { return true })
	return Answer{Do: Send, Folder: f}
}
