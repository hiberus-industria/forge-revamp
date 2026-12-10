package claudecode

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/fixture"
	"github.com/hiberus-industria/forge/cli/internal/collect/schema"
)

// Schema vuelca la estructura de los transcripts sin ningún valor (forge
// debug schema, D104).
func (c *Collector) Schema(_ context.Context, env collect.Env) ([]schema.Source, error) {
	sessions, err := listSessions(projectsDir(env))
	if err != nil {
		return nil, err
	}
	main := schema.NewJSONL("projects/*/<session>.jsonl", "type")
	sub := schema.NewJSONL("projects/*/<session>/subagents/agent-*.jsonl", "type")
	calls := schema.NewJSONL("projects/*/<session>/subagents/model-calls/calls.jsonl.record", "type")
	for _, s := range sessions {
		if s.main != "" {
			if err := main.AddFile(s.main); err != nil {
				return nil, err
			}
		}
		for _, p := range s.subagents {
			if err := sub.AddFile(p); err != nil {
				return nil, err
			}
		}
		if s.calls != "" {
			if err := calls.AddFile(s.calls); err != nil {
				return nil, err
			}
		}
	}
	return []schema.Source{main.Source(), sub.Source(), calls.Source()}, nil
}

// usageKeys son las claves de usage que lee el recolector.
var usageKeys = []string{
	"input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens",
	"cache_creation.ephemeral_5m_input_tokens", "cache_creation.ephemeral_1h_input_tokens",
	"output_tokens_details.thinking_tokens", "speed",
}

func prefixed(prefix string, keys []string) []string {
	out := make([]string, len(keys))
	for i, k := range keys {
		out[i] = prefix + k
	}
	return out
}

// fixtureRules es lo que sale de cada línea en forge debug fixtures: la lista
// blanca del parser y poco más (subtype e isSidechain ayudan a revisar).
// Ids, rutas y ramas salen seudonimizados.
var fixtureRules = fixture.Rules{
	Keep: append(append([]string{
		"type", "subtype", "timestamp", "version", "entrypoint", "effort", "isMeta",
		"isCompactSummary", "isSidechain", "origin.kind", "message.model",
		"attachment.type", "attachment.source", "attachment.sent.model", "attachment.came.isAborted",
	}, prefixed("message.usage.", usageKeys)...), prefixed("attachment.came.usage.", usageKeys)...),
	Pseudo: []string{
		"uuid", "parentUuid", "sessionId", "agentId", "requestId", "message.id",
		"attachment.came.requestId", "cwd", "gitBranch",
	},
}

// Fixtures copia los transcripts anonimizados a dir con la misma estructura
// (dir sirve como CLAUDE_CONFIG_DIR): proyectos numerados, sesiones y
// subagentes con nombres seudonimizados.
func (c *Collector) Fixtures(_ context.Context, env collect.Env, dir string) ([]string, error) {
	sessions, err := listSessions(projectsDir(env))
	if err != nil {
		return nil, err
	}
	projects := map[string]string{}
	var out []string
	for _, s := range sessions {
		project := s.project
		pname, ok := projects[project]
		if !ok {
			pname = fmt.Sprintf("project-%03d", len(projects)+1)
			projects[project] = pname
		}
		sid := fixture.Pseudonym(s.id)
		base := filepath.Join(dir, "projects", pname)
		write := func(src, dst string) error {
			if err := writeFixture(src, dst); err != nil {
				return err
			}
			out = append(out, dst)
			return nil
		}
		if s.main != "" {
			if err := write(s.main, filepath.Join(base, sid+".jsonl")); err != nil {
				return nil, err
			}
		}
		for i, p := range s.subagents {
			if err := write(p, filepath.Join(base, sid, "subagents", fmt.Sprintf("agent-%03d.jsonl", i+1))); err != nil {
				return nil, err
			}
		}
		if s.calls != "" {
			if err := write(s.calls, filepath.Join(base, sid, "subagents", "model-calls", "calls.jsonl.record")); err != nil {
				return nil, err
			}
		}
	}
	return out, nil
}

func writeFixture(src, dst string) error {
	var records []map[string]any
	if _, err := collect.ReadLines(src, collect.FileCursor{}, func(raw []byte) error {
		var obj map[string]any
		if json.Unmarshal(raw, &obj) == nil {
			records = append(records, fixtureRules.Project(obj))
		}
		return nil
	}); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return fmt.Errorf("create fixture dir: %w", err)
	}
	return fixture.WriteJSONL(dst, records)
}
