package tui

import (
	"strings"
	"time"

	"charm.land/lipgloss/v2"

	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
)

// Status es lo que muestra forge status. Lo rellena el comando desde
// ~/forge/state (sin red).
type Status struct {
	Server      string
	LoggedIn    bool
	Unreadable  bool // credenciales que no se pueden leer
	Name, Email string
	DeviceID    string
	Blocked     *queue.Blocked
	Pending     int64
	DeadLetter  int64
	Running     bool      // hay un daemon con el lock del centro
	LastPass    time.Time // cero: el daemon aún no ha pasado
	LastSent    time.Time
	// Collectors son los recolectores con el harness instalado (D104).
	Collectors []Collector
}

// Collector es el estado de un recolector para forge status.
type Collector struct {
	Kind    string
	Version string // versión del harness
	Status  string // ok | untested | paused
	Since   time.Time
}

// harnessNames son los nombres que ve la persona.
var harnessNames = map[string]string{
	"claude_code": "Claude Code",
	"opencode":    "opencode",
	"copilot_cli": "Copilot CLI",
	"vscode":      "Copilot en VS Code",
}

func harnessName(kind string) string {
	if n, ok := harnessNames[kind]; ok {
		return n
	}
	return kind
}

// RenderStatus pinta las tarjetas de forge status.
func RenderStatus(th theme.Theme, s Status, now time.Time) string {
	var b strings.Builder
	b.WriteString(header(th, "estado"))

	account := []row{{"Servidor", th.Text.Render(s.Server)}}
	switch {
	case s.Unreadable:
		account = append(account, row{"Sesión", th.Error.Render(theme.IconFail + " credenciales ilegibles: ejecuta forge login")})
	case !s.LoggedIn:
		account = append(account, row{"Sesión", th.Error.Render(theme.IconFail + " sin sesión: ejecuta forge login")})
	default:
		who := s.Email
		if s.Name != "" {
			who = s.Name + " · " + s.Email
		}
		account = append(account, row{"Persona", th.Text.Render(who)})
		if s.Blocked != nil && s.Blocked.Reason == queue.BlockedSessionExpired {
			account = append(account, row{"Sesión", th.Error.Render(theme.IconFail + " caducada: ejecuta forge login")})
		} else {
			account = append(account, row{"Sesión", th.OK.Render(theme.IconDone + " activa")})
		}
	}

	device := []row{}
	if s.DeviceID == "" {
		device = append(device, row{"Dispositivo", th.Error.Render(theme.IconPending + " sin registrar: ejecuta forge login")})
	} else {
		device = append(device, row{"Dispositivo", th.Text.Render(s.DeviceID)})
	}
	switch {
	case !s.Running && s.LastPass.IsZero():
		device = append(device, row{"Daemon", th.Error.Render(theme.IconPending + " parado; aún no ha hecho ninguna pasada")})
	case !s.Running:
		device = append(device, row{"Daemon", th.Error.Render(theme.IconPending+" parado") + th.Muted.Render(" · última pasada "+theme.Ago(s.LastPass, now))})
	case s.LastPass.IsZero():
		device = append(device, row{"Daemon", th.Text.Render("en marcha") + th.Muted.Render(" · aún no ha hecho ninguna pasada")})
	default:
		device = append(device, row{"Daemon", th.Text.Render("en marcha · última pasada " + theme.Ago(s.LastPass, now))})
	}

	send := sendState(th, s, now)
	send = append(send, row{"Pendientes", th.Text.Render(theme.Count(s.Pending, "uso", "usos"))})
	if s.DeadLetter > 0 {
		send = append(send, row{"Apartados", th.Error.Render(theme.Count(s.DeadLetter, "uso rechazado", "usos rechazados") + " por el servidor")})
	}
	if !s.LastSent.IsZero() {
		send = append(send, row{"Último envío", th.Text.Render(theme.Ago(s.LastSent, now))})
	}

	cards := []string{card(th, "Cuenta", account), card(th, "Este equipo", device), card(th, "Envío", send)}
	if len(s.Collectors) > 0 {
		cards = append(cards, card(th, "Harnesses", collectorRows(th, s.Collectors, now)))
	}
	b.WriteString(lipgloss.JoinVertical(lipgloss.Left, cards...))
	return b.String()
}

// sendState es el estado del envío y, si está parado, qué hacer.
func sendState(th theme.Theme, s Status, now time.Time) []row {
	switch {
	case s.Blocked == nil && s.LoggedIn && s.DeviceID != "":
		return []row{{"Estado", th.OK.Render(theme.IconDone + " enviando")}}
	case s.Blocked == nil:
		return []row{{"Estado", th.Muted.Render(theme.IconPending + " en espera de forge login")}}
	case s.Blocked.Reason == queue.BlockedForbidden:
		return []row{
			{"Estado", th.Error.Render(theme.IconFail+" parado: dispositivo revocado") + th.Muted.Render(" "+theme.Ago(s.Blocked.Since, now))},
			{"Qué hacer", th.Text.Render("forge login · lo pendiente se conserva")},
		}
	default:
		return []row{
			{"Estado", th.Error.Render(theme.IconFail+" parado: sesión caducada") + th.Muted.Render(" "+theme.Ago(s.Blocked.Since, now))},
			{"Qué hacer", th.Text.Render("forge login · lo pendiente se conserva")},
		}
	}
}

// collectorRows dice qué lee Forge de cada harness (D104): en pausa, lo que
// se use se guarda en el harness y se envía al actualizar Forge.
func collectorRows(th theme.Theme, cs []Collector, now time.Time) []row {
	var rows []row
	for _, c := range cs {
		name := harnessName(c.Kind)
		label := name
		if c.Version != "" {
			label += " " + c.Version
		}
		switch c.Status {
		case "paused":
			rows = append(rows,
				row{name, th.Error.Render(theme.IconFail+" en pausa") + th.Muted.Render(" "+theme.Ago(c.Since, now))},
				row{"", th.Text.Render(label + ": Forge aún no entiende esta versión. Lo que uses se guarda en " +
					name + " y se enviará al actualizar Forge.")})
		case "untested":
			rows = append(rows, row{name, th.Muted.Render(theme.IconPending + " " + label + ": versión no probada, se lee igual")})
		default:
			rows = append(rows, row{name, th.OK.Render(theme.IconDone+" leyendo") + th.Muted.Render(" "+c.Version)})
		}
	}
	return rows
}

type row struct{ label, value string }

func card(th theme.Theme, title string, rows []row) string {
	lines := []string{th.CardTitle.Render(title)}
	for _, r := range rows {
		lines = append(lines, lipgloss.JoinHorizontal(lipgloss.Top, th.Label.Render(r.label), r.value))
	}
	return th.Card.Width(78).Render(strings.Join(lines, "\n"))
}
