package signals

import (
	"slices"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/journal"
)

// Notice es el aviso de un hook: en qué carpeta trabaja una sesión o un subagente
// suyo. Lo manda forge hook al receptor.
type Notice struct {
	Hook    string    `json:"hook"`
	Session string    `json:"session"`
	Agent   string    `json:"agent,omitempty"`
	Folder  string    `json:"cwd"`
	At      time.Time `json:"at"`
}

// Atributos de un registro journal.Folder.
const (
	NoticeSession = "session"
	NoticeAgent   = "agent"
	NoticeFolder  = "cwd"
)

// SourceOf es la herramienta de un hook. Ninguna repite el nombre de otra: basta con él.
func SourceOf(tools []Tool, hook string) (string, bool) {
	i := slices.IndexFunc(tools, func(t Tool) bool { return slices.Contains(t.Hooks, hook) })
	if i < 0 {
		return "", false
	}
	return tools[i].Source, true
}

// Folder es el registro de un aviso. false = no vale: no es de un hook de la lista, o
// le falta algo.
func Folder(tools []Tool, n Notice) (journal.Line, bool) {
	source, ok := SourceOf(tools, n.Hook)
	if !ok || n.Session == "" || n.Folder == "" || n.At.IsZero() {
		return journal.Line{}, false
	}
	attrs := map[string]any{}
	for _, a := range []struct {
		name, value string
		limit       int
	}{{NoticeSession, n.Session, maxText}, {NoticeAgent, n.Agent, maxText}, {NoticeFolder, n.Folder, maxPath}} {
		if a.value == "" {
			continue
		}
		v, ok := cleanText(a.value, a.limit)
		if !ok {
			return journal.Line{}, false
		}
		attrs[a.name] = v
	}
	return journal.Line{Kind: journal.Folder, Source: source, Name: n.Hook, Start: n.At.UTC(), Attrs: attrs}, true
}
