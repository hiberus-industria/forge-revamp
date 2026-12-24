package claudecode

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"

	"github.com/tailscale/hujson"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	cfg "github.com/hiberus-industria/forge/cli/internal/harnesscfg/claudecode"
)

// SkipPromptHistoryEnv desactiva los transcripts de Claude Code: sin ellos
// Forge no ve su uso (08 § Comandos, doctor).
const SkipPromptHistoryEnv = "CLAUDE_CODE_SKIP_PROMPT_HISTORY"

// Diagnose avisa si los transcripts están desactivados, en el entorno o en
// el bloque env de los settings de Claude Code (collect.Diagnoser).
func (c *Collector) Diagnose(_ context.Context, env collect.Env) []harnesscfg.Finding {
	settings := filepath.Join(configDir(env), "settings.json")
	where := ""
	switch {
	case truthy(env.Env(SkipPromptHistoryEnv)):
		where = "la variable de entorno"
	case truthy(settingsSkip(settings)):
		where = settings
	}
	if where == "" {
		if !c.Detect(env).Installed {
			return nil
		}
		return []harnesscfg.Finding{{
			ID: "claude_code.transcripts", Status: harnesscfg.CheckOK, Title: "Claude Code: transcripts",
			Detail: "Activos: Forge lee el uso de " + projectsDir(env) + ".",
		}, cfg.StatuslineFinding(env.Harness())}
	}
	return []harnesscfg.Finding{{
		ID: "claude_code.transcripts", Status: harnesscfg.CheckWarn, Code: "skip_prompt_history",
		Title:  "Claude Code: transcripts desactivados",
		Detail: SkipPromptHistoryEnv + " está activo en " + where + ": Claude Code no guarda transcripts y su uso no llega a Forge.",
		Fix:    "Quita " + SkipPromptHistoryEnv + " de tu entorno o de los settings de Claude Code",
	}, cfg.StatuslineFinding(env.Harness())}
}

// settingsSkip lee solo env.CLAUDE_CODE_SKIP_PROMPT_HISTORY de los settings
// (el resto del bloque env puede llevar secretos: no se decodifica).
func settingsSkip(path string) string {
	raw, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	std, err := hujson.Standardize(raw)
	if err != nil {
		return ""
	}
	var s struct {
		Env struct {
			Skip json.RawMessage `json:"CLAUDE_CODE_SKIP_PROMPT_HISTORY"`
		} `json:"env"`
	}
	if json.Unmarshal(std, &s) != nil || s.Env.Skip == nil {
		return ""
	}
	var v any
	if json.Unmarshal(s.Env.Skip, &v) != nil {
		return ""
	}
	switch v := v.(type) {
	case string:
		return v
	case bool:
		if v {
			return "true"
		}
	case float64:
		if v != 0 {
			return "1"
		}
	}
	return ""
}

func truthy(v string) bool {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "1", "true", "yes", "on":
		return true
	}
	return false
}
