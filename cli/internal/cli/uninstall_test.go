package cli

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/opencode"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
	"github.com/hiberus-industria/forge/cli/internal/uninstall"
)

// Antes de desinstalar se dice lo que se va a perder: la respuesta de opencode y ~/forge.
func TestUninstallQuestion(t *testing.T) {
	home := t.TempDir()
	e := harnesscfg.Env{UserHome: home, ForgeHome: filepath.Join(home, "forge"), Port: 47318}
	service := filepath.Join(home, ".config", "opencode", "service.json")
	must(t, os.MkdirAll(filepath.Dir(service), 0o755))
	must(t, os.WriteFile(service, []byte("{}"), 0o600))
	active := `{"data":{"ses_1":{}}}`
	oc := opencode.Tool{Run: func(_ context.Context, _ []string, args ...string) ([]byte, error) {
		return []byte(map[string]string{"get": e.URL(""), "status": "http://127.0.0.1:4096", "session.active": active}[args[1]]), nil
	}}
	ask := func(oc opencode.Tool, purge bool) string {
		return uninstallQuestion(context.Background(), oc, e, purge)
	}
	const cut = "opencode está respondiendo"
	if q := ask(oc, false); !strings.HasPrefix(q, cut) || !strings.Contains(q, "Se conserva "+e.ForgeHome) {
		t.Errorf("answering: %s", q)
	}
	if q := ask(oc, true); !strings.HasPrefix(q, cut) || !strings.Contains(q, "borrar "+e.ForgeHome) {
		t.Errorf("answering, purge: %s", q)
	}
	active = `{"data":{}}`
	for name, oc := range map[string]opencode.Tool{"free": oc, "not installed": {}} {
		if q := ask(oc, false); strings.Contains(q, "opencode") {
			t.Errorf("%s: %s", name, q)
		}
	}
}

func TestUninstallSummarySaysWhatIsLeft(t *testing.T) {
	s := uninstallSummary(theme.Theme{}, "/f", false, uninstall.Report{ByHand: []*harnesscfg.ManualError{{Path: "/x/service.json", Undo: "ejecuta «orden»"}}})
	if !strings.Contains(s, "Queda algo de Forge en /x/service.json: ejecuta «orden».") {
		t.Errorf("summary:\n%s", s)
	}
}
