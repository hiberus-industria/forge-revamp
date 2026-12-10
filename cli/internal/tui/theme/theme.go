// Package theme es el estilo visual común de la TUI de forge (08 § Comandos):
// la paleta de Forge (docs/design/tokens.md) en claro y oscuro, los iconos y
// los formatos es-ES. Sin color con NO_COLOR o fuera de un terminal: la salida
// pasa por lipgloss.Fprint, que degrada a texto plano.
package theme

import (
	"image/color"
	"io"
	"os"

	"charm.land/lipgloss/v2"
	"github.com/charmbracelet/x/term"
)

// Iconos comunes.
const (
	IconDone     = "✓"
	IconWarn     = "⚠"
	IconFail     = "✗"
	IconAssigned = "◆" // imputado
	IconPending  = "◇" // sin tarea / pendiente
)

// Theme son los colores y estilos para un fondo claro u oscuro.
type Theme struct {
	Dark bool

	Ink, Graphite, RedPencil, Highlighter, Rule color.Color

	Brand     lipgloss.Style // «forge»
	Title     lipgloss.Style
	Text      lipgloss.Style
	Muted     lipgloss.Style // lo secundario y lo provisional, en grafito
	Error     lipgloss.Style
	OK        lipgloss.Style
	Highlight lipgloss.Style // subrayador: lo que hay que mirar ahora
	Code      lipgloss.Style // rutas, comandos, URLs
	Card      lipgloss.Style
	CardTitle lipgloss.Style
	Label     lipgloss.Style
}

// New construye el tema. Los valores son los de tokens.md.
func New(dark bool) Theme {
	pick := lipgloss.LightDark(dark)
	t := Theme{
		Dark:        dark,
		Ink:         pick(lipgloss.Color("#1C2541"), lipgloss.Color("#E4E9E0")),
		Graphite:    pick(lipgloss.Color("#5E6672"), lipgloss.Color("#9AA3B2")),
		RedPencil:   pick(lipgloss.Color("#B23A2A"), lipgloss.Color("#F08A72")),
		Highlighter: pick(lipgloss.Color("#E9DD62"), lipgloss.Color("#D9CC5A")),
		Rule:        pick(lipgloss.Color("#D3DACD"), lipgloss.Color("#2C3650")),
	}
	t.Brand = lipgloss.NewStyle().Bold(true).Foreground(t.Ink)
	t.Title = lipgloss.NewStyle().Bold(true).Foreground(t.Ink)
	t.Text = lipgloss.NewStyle().Foreground(t.Ink)
	t.Muted = lipgloss.NewStyle().Foreground(t.Graphite)
	t.Error = lipgloss.NewStyle().Bold(true).Foreground(t.RedPencil)
	t.OK = lipgloss.NewStyle().Bold(true).Foreground(t.Ink)
	// El texto sobre el subrayador siempre es ink claro, también en oscuro (tokens.md).
	t.Highlight = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("#1C2541")).Background(t.Highlighter)
	t.Code = lipgloss.NewStyle().Foreground(t.Ink).Underline(true)
	t.Card = lipgloss.NewStyle().Border(lipgloss.RoundedBorder()).BorderForeground(t.Graphite).Padding(0, 2)
	t.CardTitle = lipgloss.NewStyle().Bold(true).Foreground(t.Ink)
	t.Label = lipgloss.NewStyle().Foreground(t.Graphite).Width(14)
	return t
}

// IsTerminal dice si w es un terminal interactivo.
func IsTerminal(w io.Writer) bool {
	f, ok := w.(*os.File)
	return ok && term.IsTerminal(f.Fd())
}

// Detect elige claro u oscuro preguntando al terminal; fuera de un terminal no
// pregunta (no bloquea comandos no interactivos) y usa el oscuro.
func Detect(out io.Writer) Theme {
	if !IsTerminal(out) || !IsTerminal(os.Stdin) {
		return New(true)
	}
	return New(lipgloss.HasDarkBackground(os.Stdin, out.(*os.File)))
}

// Print escribe s degradando el color al perfil de w (NO_COLOR, sin terminal).
func Print(w io.Writer, s string) {
	_, _ = lipgloss.Fprintln(w, s)
}
