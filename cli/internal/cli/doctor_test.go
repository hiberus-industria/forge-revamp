package cli

import (
	"errors"
	"fmt"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/doctor"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
)

// Lo que tiene que arreglar la persona se le dice en español, y lo demás, en su línea.
func TestFixLinesSayWhatToFixByHand(t *testing.T) {
	manual := &harnesscfg.ManualError{Path: "/x/settings.json", Err: errors.New("unexpected type")}
	err := errors.Join(fmt.Errorf("configure claude_code: %w", manual), errors.New("servicio: no arranca"))
	got := fixLines(theme.Theme{}, doctor.FixResult{Changed: []string{"/x/plugin"}}, err)
	want := "✓ Configurado /x/plugin\n" +
		"⚠ Corrige /x/settings.json, que Forge no entiende, y ejecuta forge doctor --fix.\n" +
		"✗ servicio: no arranca\n"
	if got != want {
		t.Errorf("got:\n%s\nwant:\n%s", got, want)
	}
}
