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
	LastPass    time.Time // cero: el daemon aún no ha pasado
	LastSent    time.Time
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
	if s.LastPass.IsZero() {
		device = append(device, row{"Daemon", th.Muted.Render(theme.IconPending + " aún no ha hecho ninguna pasada")})
	} else {
		device = append(device, row{"Daemon", th.Text.Render("última pasada " + theme.Ago(s.LastPass, now))})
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

type row struct{ label, value string }

func card(th theme.Theme, title string, rows []row) string {
	lines := []string{th.CardTitle.Render(title)}
	for _, r := range rows {
		lines = append(lines, lipgloss.JoinHorizontal(lipgloss.Top, th.Label.Render(r.label), r.value))
	}
	return th.Card.Width(78).Render(strings.Join(lines, "\n"))
}
