package opencode_test

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/opencode"
)

func TestDoctorWarnsAboutLiteLLMModelsWithoutPrice(t *testing.T) {
	home := t.TempDir()
	vars := map[string]string{}
	env := collect.Env{UserHome: home, GOOS: "linux", Getenv: func(k string) string { return vars[k] }}
	c := opencode.New()
	diag := func() []collect.Finding { return c.Diagnose(context.Background(), env) }
	write := func(p, s string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(s), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	if f := diag(); len(f) != 0 {
		t.Fatalf("without config = %+v", f)
	}
	global := filepath.Join(home, ".config", "opencode", "opencode.jsonc")
	write(global, `{
		// configuración del equipo
		"provider": {
			"litellm": {
				"options": {"baseURL": "https://llm.example", "apiKey": "sk-litellm-secret"},
				"models": {
					"claude-opus": {"cost": {"input": 15, "output": 75}},
					"gpt-mini": {"name": "GPT mini"},
					"half": {"cost": {"input": 1}},
				},
			},
			"zai": {"models": {"glm": {}}},
		},
	}`)
	f := diag()
	if len(f) != 1 || f[0].Status != collect.CheckWarn || f[0].Code != "litellm_without_price" {
		t.Fatalf("findings = %+v", f)
	}
	if !strings.Contains(f[0].Detail, "gpt-mini, half") || strings.Contains(f[0].Detail, "claude-opus") {
		t.Fatalf("detail = %q", f[0].Detail)
	}
	for _, s := range []string{f[0].Detail, f[0].Fix, f[0].Title} {
		if strings.Contains(s, "sk-litellm-secret") || strings.Contains(s, "llm.example") {
			t.Fatal("the finding leaks provider options")
		}
	}

	// OPENCODE_CONFIG completa los precios que faltan: opencode combina.
	extra := filepath.Join(home, "team.json")
	write(extra, `{"provider": {"litellm": {"models": {"gpt-mini": {"cost": {"input": 0.1, "output": 0.4}}, "half": {"cost": {"input": 1, "output": 2}}}}}}`)
	vars[opencode.ConfigEnv] = extra
	if f := diag(); len(f) != 1 || f[0].Status != collect.CheckOK {
		t.Fatalf("with team config = %+v", f)
	}

	write(global, `{not json`)
	if f := diag(); len(f) != 1 || f[0].Code != "config_unreadable" {
		t.Fatalf("broken config = %+v", f)
	}
}
