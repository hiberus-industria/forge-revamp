package copilotvscode

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/fixture"
	"github.com/hiberus-industria/forge/cli/internal/collect/schema"
)

// Schema vuelca la estructura del fichero sin ningún valor (forge debug
// schema, D104). Todas las líneas van juntas: el nombre del span lleva el
// modelo y no sirve de tipo.
func (c *Collector) Schema(_ context.Context, env collect.Env) ([]schema.Source, error) {
	j := schema.NewJSONL("forge/telemetry/vscode/copilot-chat.jsonl", "")
	p := File(env.ForgeHome)
	if _, err := os.Stat(p); err == nil {
		if err := j.AddFile(p); err != nil {
			return nil, err
		}
	}
	return []schema.Source{j.Source()}, nil
}

// Atributos que salen en forge debug fixtures: los que lee el recolector.
// Los ids de sesión y la rama salen seudonimizados; de request.options solo
// el esfuerzo.
var (
	keepAttrs = []string{
		"gen_ai.operation.name", "gen_ai.response.model", "gen_ai.request.model", "gen_ai.agent.name",
		"gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens", "gen_ai.usage.cache_read.input_tokens",
		"copilot_chat.copilot_usage_nano_aiu", "copilot_chat.request.max_prompt_tokens",
	}
	pseudoAttrs = []string{
		"copilot_chat.chat_session_id", "copilot_chat.parent_chat_session_id", "github.copilot.git.branch",
	}
)

// Fixtures copia el fichero a dir/copilot-chat.jsonl reducido a la lista
// blanca: spans con sus ids seudonimizados, horas y los atributos que se
// leen; logs y métricas, solo su forma.
func (c *Collector) Fixtures(_ context.Context, env collect.Env, dir string) ([]string, error) {
	src := File(env.ForgeHome)
	f, err := os.Open(src)
	if err != nil {
		return nil, fmt.Errorf("open vscode telemetry: %w", err)
	}
	defer func() { _ = f.Close() }()
	var records []map[string]any
	r := bufio.NewReaderSize(f, 64*1024)
	for {
		b, err := r.ReadBytes('\n')
		if len(strings.TrimSpace(string(b))) > 0 {
			if rec := fixtureRecord(b); rec != nil {
				records = append(records, rec)
			}
		}
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("read vscode telemetry: %w", err)
		}
	}
	dst := filepath.Join(dir, "copilot-chat.jsonl")
	if err := fixture.WriteJSONL(dst, records); err != nil {
		return nil, err
	}
	return []string{dst}, nil
}

// fixtureRecord reduce una línea a lo que lee el recolector.
func fixtureRecord(b []byte) map[string]any {
	var obj map[string]any
	if json.Unmarshal(b, &obj) != nil {
		return nil
	}
	switch {
	case obj["spanId"] != nil:
		out := map[string]any{"traceId": pseudo(obj["traceId"]), "spanId": pseudo(obj["spanId"]),
			"name": spanName(obj["name"]), "startTime": obj["startTime"], "endTime": obj["endTime"]}
		if p, ok := obj["parentSpanContext"].(map[string]any); ok {
			out["parentSpanContext"] = map[string]any{"spanId": pseudo(p["spanId"])}
		}
		out["attributes"] = fixtureAttrs(obj["attributes"])
		if res := fixtureResource(obj["resource"]); res != nil {
			out["resource"] = res
		}
		return out
	case obj["hrTime"] != nil:
		return map[string]any{"hrTime": obj["hrTime"], "attributes": map[string]any{}}
	case obj["scopeMetrics"] != nil:
		return map[string]any{"resource": map[string]any{}, "scopeMetrics": []any{}}
	}
	return map[string]any{"unknown": true}
}

// spanName conserva "chat <modelo>" e "invoke_agent <agente>"; el resto de
// spans (de otras extensiones) salen como "other".
func spanName(v any) string {
	s, _ := v.(string)
	if strings.HasPrefix(s, "chat") || strings.HasPrefix(s, "invoke_agent") || strings.HasPrefix(s, "execute_tool") {
		return s
	}
	return "other"
}

func fixtureAttrs(v any) map[string]any {
	a, _ := v.(map[string]any)
	out := map[string]any{}
	for _, k := range keepAttrs {
		if x, ok := a[k]; ok {
			out[k] = x
		}
	}
	for _, k := range pseudoAttrs {
		if x, ok := a[k]; ok {
			out[k] = pseudo(x)
		}
	}
	if s, ok := a["copilot_chat.request.options"].(string); ok {
		var e effortOption
		raw, _ := json.Marshal(s)
		_ = e.UnmarshalJSON(raw)
		opts, _ := json.Marshal(map[string]any{"reasoning": map[string]string{"effort": e.Effort}})
		if e.Effort == "" {
			opts = []byte("{}")
		}
		out["copilot_chat.request.options"] = string(opts)
	}
	return out
}

func fixtureResource(v any) map[string]any {
	raw, err := json.Marshal(v)
	if err != nil {
		return nil
	}
	var r resource
	if r.UnmarshalJSON(raw) != nil || r.Service == "" {
		return nil
	}
	return map[string]any{"attributes": map[string]any{"service.name": r.Service, "service.version": r.Version}}
}

func pseudo(v any) any {
	s, ok := v.(string)
	if !ok || s == "" {
		return v
	}
	return fixture.Pseudonym(s)
}
