package tui

import (
	"fmt"
	"strings"

	"charm.land/lipgloss/v2"
	"github.com/charmbracelet/x/ansi"

	"github.com/hiberus-industria/forge/cli/internal/doctor"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
)

// RenderDoctor pinta el checklist de forge doctor: ✓/⚠/✗ por comprobación,
// con el detalle y el remedio de lo que no está bien.
func RenderDoctor(th theme.Theme, r doctor.Report) string {
	var b strings.Builder
	b.WriteString(header(th, "doctor"))
	var forge, harness []harnesscfg.Finding
	for _, c := range r.Checks {
		if strings.HasPrefix(c.ID, "forge.") {
			forge = append(forge, c)
		} else {
			harness = append(harness, c)
		}
	}
	b.WriteString(section(th, "Forge", forge))
	if len(harness) > 0 {
		b.WriteString("\n" + section(th, "Harnesses", harness))
	}
	b.WriteString("\n" + doctorSummary(th, r) + "\n")
	return b.String()
}

func section(th theme.Theme, title string, checks []harnesscfg.Finding) string {
	var b strings.Builder
	b.WriteString(th.Title.Render(title) + "\n")
	for _, c := range checks {
		b.WriteString("  " + checkIcon(th, c.Status) + " " + th.Text.Render(c.Title) + "\n")
		if c.Detail != "" {
			b.WriteString(indented(th.Muted, c.Detail) + "\n")
		}
		if c.Status != harnesscfg.CheckOK && c.Fix != "" {
			b.WriteString(indented(th.Text, "→ "+c.Fix) + "\n")
		}
	}
	return b.String()
}

// indented ajusta el texto a 74 columnas con 4 de sangría, sin rellenar
// las líneas con espacios.
func indented(st lipgloss.Style, s string) string {
	lines := strings.Split(ansi.Wordwrap(s, 74, ""), "\n")
	for i, l := range lines {
		lines[i] = "    " + st.Render(l)
	}
	return strings.Join(lines, "\n")
}

func checkIcon(th theme.Theme, status string) string {
	switch status {
	case harnesscfg.CheckFail:
		return th.Error.Render(theme.IconFail)
	case harnesscfg.CheckWarn:
		return th.Highlight.Render(theme.IconWarn)
	}
	return th.OK.Render(theme.IconDone)
}

func doctorSummary(th theme.Theme, r doctor.Report) string {
	var fails, warns int
	for _, c := range r.Checks {
		switch c.Status {
		case harnesscfg.CheckFail:
			fails++
		case harnesscfg.CheckWarn:
			warns++
		}
	}
	if fails == 0 && warns == 0 {
		return th.OK.Render(theme.IconDone + " Todo en orden.")
	}
	var parts []string
	if fails > 0 {
		parts = append(parts, plural(fails, "fallo", "fallos"))
	}
	if warns > 0 {
		parts = append(parts, plural(warns, "aviso", "avisos"))
	}
	out := th.Error.Render(strings.Join(parts, " y ") + ".")
	if r.Fixable() {
		out += th.Text.Render(" forge doctor --fix reaplica la configuración y el servicio.")
	}
	return out
}

func plural(n int, one, many string) string {
	if n == 1 {
		return fmt.Sprintf("1 %s", one)
	}
	return fmt.Sprintf("%d %s", n, many)
}
