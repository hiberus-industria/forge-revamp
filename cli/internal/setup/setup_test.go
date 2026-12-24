package setup_test

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/tools"
	"github.com/hiberus-industria/forge/cli/internal/setup"
)

func TestDetectListsTheInstalledToolsWithTheirFiles(t *testing.T) {
	user := t.TempDir()
	e := harnesscfg.Env{UserHome: user, ForgeHome: filepath.Join(user, "forge"), GOOS: "linux", Root: t.TempDir()}
	if hs := setup.Detect(tools.All(nil), e); len(hs) != 0 {
		t.Fatalf("an empty machine: %+v", hs)
	}
	for _, d := range []string{".claude", ".codex"} {
		if err := os.Mkdir(filepath.Join(user, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	got := setup.Targets(setup.Detect(tools.All(nil), e))
	want := []string{"Claude Code: " + filepath.Join(user, ".claude", "settings.json"), "Codex: " + filepath.Join(user, ".codex", "config.toml")}
	if !slices.Equal(got, want) {
		t.Errorf("targets:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}
