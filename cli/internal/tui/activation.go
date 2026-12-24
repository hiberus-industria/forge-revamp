package tui

import (
	"slices"
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/activation"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
)

// RenderActivation dice cómo han quedado las herramientas: qué se ha cambiado y con qué copia
// de seguridad, qué falta y cuáles hay que volver a abrir. Vacío si no hay nada que contar.
//
// Las rutas, las órdenes y lo que hay que escribir a mano van en su línea, sin partirlas: se
// copian.
func RenderActivation(th theme.Theme, r activation.Report) string {
	if r.Port == "" && !r.InBackground && len(r.Tools) == 0 {
		return ""
	}
	var b strings.Builder
	copied := func(st string) { b.WriteString("      " + th.Code.Render(st) + "\n") }
	b.WriteString("\n" + th.Title.Render("Telemetría de las herramientas") + "\n")
	if r.Port != "" {
		b.WriteString(stepLine(th, setupStep{title: "Sin configurar", state: stepWarn, detail: r.Port + ". Forge lo vuelve a intentar solo."}, "") + "\n")
	}
	if r.InBackground {
		b.WriteString(stepLine(th, setupStep{title: "Sin configurar todavía", state: stepWarn, detail: "Forge está leyendo lo último que han hecho y las configura solo en unos minutos. Míralo con forge status."}, "") + "\n")
	}
	for _, t := range r.Tools {
		state, text := toolText(t)
		b.WriteString(stepLine(th, setupStep{title: harnesscfg.DisplayName(t.Kind), state: state, detail: text}, "") + "\n")
		for _, f := range t.Files {
			copied(f.Path)
			if f.Backup != "" {
				b.WriteString("      " + th.Muted.Render("copia: ") + th.Code.Render(f.Backup) + "\n")
			}
		}
	}
	again := slices.DeleteFunc(slices.Clone(r.Tools), func(t activation.Tool) bool { return !t.Restart })
	if len(again) > 0 {
		b.WriteString("\n" + th.Title.Render("Para que Forge las cuente") + "\n")
	}
	for _, t := range again {
		help, command := harnesscfg.RestartHelp(t.Kind)
		b.WriteString(indented(th.Text, harnesscfg.DisplayName(t.Kind)+" · "+help) + "\n")
		if command != "" {
			copied(command)
		}
	}
	for _, t := range r.Tools {
		for _, f := range t.Fixes {
			if f.Write != "" {
				b.WriteString("\n" + th.Title.Render("Lo que tiene que llevar la configuración de "+harnesscfg.DisplayName(t.Kind)) + "\n\n" +
					strings.TrimRight(f.Write, "\n") + "\n")
			}
		}
	}
	return b.String()
}

// toolText es cómo ha quedado una herramienta.
func toolText(t activation.Tool) (stepState, string) {
	switch t.State {
	case activation.Applied:
		if len(t.Files) == 0 {
			return stepDone, "Ya estaba lista."
		}
		return stepDone, "Configurada."
	case activation.Waiting:
		return stepPending, "Está respondiendo: Forge la configura cuando acabe, sin cortarla."
	case activation.OtherDestination:
		return stepWarn, "Envías su telemetría a otro sitio, y Forge no lo cambia: ese uso no se cuenta. Lo dice " + t.Where + "."
	case activation.Managed:
		return stepWarn, "Su telemetría la configura tu empresa: ese uso no se cuenta. Lo dice " + t.Where + "."
	case activation.NotFound:
		return stepWarn, "Forge no encuentra su programa. Ejecuta forge setup en un terminal donde funcione."
	case activation.ByHand:
		help := make([]string, len(t.Fixes))
		for i, f := range t.Fixes {
			help[i] = f.Help + "."
		}
		return stepWarn, strings.Join(help, "\n")
	case activation.Failed:
	}
	return stepFailed, "No se ha podido configurar, y Forge lo repite en una hora: " + t.Error
}
