package claudecode_test

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/claudecode"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
)

func TestDoctorWarnsWhenTranscriptsAreDisabled(t *testing.T) {
	home := t.TempDir()
	vars := map[string]string{}
	env := collect.Env{UserHome: home, ForgeHome: filepath.Join(home, "forge"), GOOS: "linux", Getenv: func(k string) string { return vars[k] }}
	c := claudecode.New()
	diag := func() []harnesscfg.Finding { return c.Diagnose(context.Background(), env) }

	if f := diag(); len(f) != 0 {
		t.Fatalf("without Claude Code = %+v", f)
	}
	if err := os.MkdirAll(filepath.Join(home, ".claude", "projects"), 0o755); err != nil {
		t.Fatal(err)
	}
	if f := diag(); len(f) != 2 || f[0].Status != harnesscfg.CheckOK || f[1].Code != "statusline_missing" || !f[1].Fixable {
		t.Fatalf("installed = %+v", f)
	}

	settings := filepath.Join(home, ".claude", "settings.json")
	write := func(s string) {
		if err := os.WriteFile(settings, []byte(s), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	for _, s := range []string{
		`{"env": {"CLAUDE_CODE_SKIP_PROMPT_HISTORY": "1", "ANTHROPIC_API_KEY": "sk-secret"}}`,
		`{"env": {"CLAUDE_CODE_SKIP_PROMPT_HISTORY": true}} // comentario`,
	} {
		write(s)
		f := diag()
		if len(f) != 2 || f[0].Status != harnesscfg.CheckWarn || f[0].Code != "skip_prompt_history" {
			t.Fatalf("settings %s = %+v", s, f)
		}
		if contains(f[0], "sk-secret") {
			t.Fatal("the finding leaks another env value")
		}
	}
	write(`{"env": {"CLAUDE_CODE_SKIP_PROMPT_HISTORY": "0"}}`)
	if f := diag(); f[0].Status != harnesscfg.CheckOK {
		t.Fatalf("disabled flag = %+v", f)
	}
	vars[claudecode.SkipPromptHistoryEnv] = "true"
	if f := diag(); f[0].Code != "skip_prompt_history" {
		t.Fatalf("env var = %+v", f)
	}
}

func contains(f harnesscfg.Finding, s string) bool {
	return strings.Contains(f.Title+f.Detail+f.Fix+f.Code, s)
}

func TestConfigureInstallsTheStatusline(t *testing.T) {
	home := t.TempDir()
	env := collect.Env{UserHome: home, ForgeHome: filepath.Join(home, "forge"), GOOS: "linux", Getenv: func(string) string { return "" }}
	c := claudecode.New()
	if got := c.Targets(env); got != nil {
		t.Fatalf("Targets without Claude Code = %v", got)
	}
	if err := os.MkdirAll(filepath.Join(home, ".claude", "projects"), 0o755); err != nil {
		t.Fatal(err)
	}
	changed, err := c.Configure(env)
	if err != nil || len(changed) != 1 {
		t.Fatalf("Configure = %v, %v", changed, err)
	}
	f := c.Diagnose(context.Background(), env)
	if f[1].ID != "claude_code.statusline" || f[1].Status != harnesscfg.CheckOK {
		t.Fatalf("after Configure = %+v", f)
	}
	if changed, _ := c.Configure(env); len(changed) != 0 {
		t.Fatal("Configure is not idempotent")
	}
}
