package codex

import (
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/fixture"
	"github.com/hiberus-industria/forge/cli/internal/collect/schema"
)

// Diagnóstico y muestras pasan por la misma lista blanca que la ingesta.
// El analizador genérico nunca recibe una línea de Codex sin proyectar.
func project(ctx context.Context, path string, visit func([]byte) error) error {
	r, err := openRollout(path)
	if err != nil {
		return err
	}
	defer r.close()
	_, err = r.read(ctx, 0, func(line []byte) error {
		rec, ok := decode(line)
		if !ok || rec.Payload == nil {
			return nil
		}
		safe, err := json.Marshal(rec)
		if err != nil {
			return fmt.Errorf("project Codex metadata: %w", err)
		}
		return visit(safe)
	})
	return err
}

// Schema describe los tipos y campos que usa el recolector.
func (*Collector) Schema(ctx context.Context, env collect.Env) ([]schema.Source, error) {
	j := schema.NewJSONL("rollout-*.jsonl[.zst]", "type")
	files := 0
	err := walk(env, func(path string, _ fs.DirEntry) error {
		files++
		return project(ctx, path, func(line []byte) error { j.AddLine(line); return nil })
	})
	if err != nil {
		return nil, err
	}
	src := j.Source()
	src.Files = files
	return []schema.Source{src}, nil
}

var rules = fixture.Rules{
	Keep: []string{
		"timestamp", "type", "payload.type", "payload.model_provider", "payload.cli_version", "payload.thread_source",
		"payload.turn_attribution.turn_trigger", "payload.model", "payload.effort",
		"payload.thread_settings.model_provider_id",
		"payload.usage.input_tokens", "payload.usage.cached_input_tokens", "payload.usage.cache_write_input_tokens",
		"payload.usage.output_tokens", "payload.usage.reasoning_output_tokens", "payload.usage.total_tokens",
	},
	Pseudo: []string{
		"payload.id", "payload.forked_from_id", "payload.source.subagent.thread_spawn.parent_thread_id",
		"payload.cwd", "payload.thread_id", "payload.turn_id", "payload.response_id", "payload.compaction_response_id",
	},
}

// Fixtures seudonimiza también los nombres de archivo, que incluyen el hilo.
func (*Collector) Fixtures(ctx context.Context, env collect.Env, dir string) ([]string, error) {
	dest := filepath.Join(dir, "sessions")
	if err := os.MkdirAll(dest, 0o700); err != nil {
		return nil, fmt.Errorf("create Codex fixtures directory: %w", err)
	}
	var paths []string
	err := walk(env, func(path string, _ fs.DirEntry) error {
		var records []map[string]any
		err := project(ctx, path, func(line []byte) error {
			var obj map[string]any
			if err := json.Unmarshal(line, &obj); err != nil {
				return fmt.Errorf("decode projected Codex metadata: %w", err)
			}
			records = append(records, rules.Project(obj))
			return nil
		})
		if err != nil || len(records) == 0 {
			return err
		}
		name := filepath.Join(dest, "rollout-"+fixture.Pseudonym(path)+".jsonl")
		if err := fixture.WriteJSONL(name, records); err != nil {
			return err
		}
		paths = append(paths, name)
		return nil
	})
	return paths, err
}

// Diagnose avisa si faltan originales. Una copia puede conservar las
// respuestas con fechas distintas, así que nunca se utiliza para recuperarlas.
func (*Collector) Diagnose(ctx context.Context, env collect.Env) []collect.Finding {
	owners := map[string]bool{}
	var forks []string
	err := walk(env, func(path string, _ fs.DirEntry) error {
		h, err := readHeader(ctx, path)
		if err != nil {
			return err
		}
		owners[h.ID] = true
		if h.Fork != "" {
			forks = append(forks, h.Fork)
		}
		return nil
	})
	if err != nil {
		return []collect.Finding{{ID: "codex.history", Status: collect.CheckWarn, Code: "unreadable", Title: "No se pudo comprobar el historial de Codex"}}
	}
	for _, parent := range forks {
		if !owners[parent] {
			return []collect.Finding{{ID: "codex.history", Status: collect.CheckWarn, Code: "missing_original",
				Title:  "Falta el hilo original de una bifurcación de Codex",
				Detail: "Una relectura solo puede recuperar las llamadas propias de los hilos disponibles."}}
		}
	}
	return nil
}
