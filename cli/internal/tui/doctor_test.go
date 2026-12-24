package tui

import (
	"bytes"
	"strings"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/doctor"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
)

func TestDoctorChecklist(t *testing.T) {
	t.Setenv("NO_COLOR", "1")
	r := doctor.Report{Checks: []harnesscfg.Finding{
		{ID: "forge.service", Status: harnesscfg.CheckFail, Title: "Servicio de Forge", Detail: "daemon parado", Fix: "forge doctor --fix", Fixable: true},
		{ID: "forge.session", Status: harnesscfg.CheckOK, Title: "Sesión", Detail: "Activa"},
		{ID: "vscode.ssh_remote", Status: harnesscfg.CheckWarn, Title: "VS Code: workspaces por SSH", Fix: "nada"},
	}}
	var b bytes.Buffer
	theme.Print(&b, RenderDoctor(theme.New(false), r))
	out := b.String()
	for _, want := range []string{"✗ Servicio de Forge", "→ forge doctor --fix", "✓ Sesión", "Harnesses", "⚠ VS Code: workspaces por SSH",
		"1 fallo y 1 aviso.", "reaplica la configuración"} {
		if !strings.Contains(out, want) {
			t.Errorf("falta %q en:\n%s", want, out)
		}
	}
	b.Reset()
	theme.Print(&b, RenderDoctor(theme.New(false), doctor.Report{Checks: r.Checks[1:2]}))
	if !strings.Contains(b.String(), "✓ Todo en orden.") {
		t.Errorf("sin fallos:\n%s", b.String())
	}
}
