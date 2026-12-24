package tui

import (
	"strings"
	"time"

	"charm.land/lipgloss/v2"

	"github.com/hiberus-industria/forge/cli/internal/activation"
	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/hint"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
)

// Status es lo que muestra forge status. Lo rellena el comando desde
// ~/forge/state (sin red).
type Status struct {
	Server   string // vacío si es el de por defecto
	LoggedIn bool
	// SessionServer es el servidor de la sesión, si no es el configurado (D217):
	// el daemon no envía hasta que la persona entre en este.
	SessionServer string
	Unreadable    bool // credenciales que no se pueden leer
	Name, Email   string
	DeviceID      string
	Blocked       *queue.Blocked
	Pending       int64
	DeadLetter    int64
	Running       bool      // hay un daemon con el lock del centro
	LastPass      time.Time // cero: el daemon aún no ha pasado
	LastSent      time.Time
	// Activation es lo que se ha configurado en las herramientas los últimos días.
	Activation activation.Report
	// Collectors son los recolectores con el harness instalado, mientras son ellos los que
	// leen (D104).
	Collectors []Collector
	// Context es el último contexto que guardó el daemon (gasto del mes,
	// días sin confirmar, cierre); nil si aún no hay. ContextAt, cuándo.
	Context   *api.MeContext
	ContextAt time.Time
}

// Collector es el estado de un recolector para forge status.
type Collector struct {
	Kind    string
	Version string // versión del harness
	Status  string // ok | untested | paused
	Since   time.Time
}

func harnessName(kind string) string { return harnesscfg.DisplayName(kind) }

// RenderStatus pinta las tarjetas de forge status.
func RenderStatus(th theme.Theme, s Status, now time.Time) string {
	var b strings.Builder
	b.WriteString(header(th, "estado"))

	account := []row{}
	if s.Server != "" {
		account = append(account, row{"Servidor", th.Text.Render(s.Server)})
	}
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
		switch {
		case s.SessionServer != "":
			account = append(account, row{"Sesión", th.Error.Render(theme.IconFail+" de otro servidor: ejecuta forge login") + th.Muted.Render(" · "+s.SessionServer)})
		case s.Blocked != nil && s.Blocked.Reason == queue.BlockedSessionExpired:
			account = append(account, row{"Sesión", th.Error.Render(theme.IconFail + " caducada: ejecuta forge login")})
		default:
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
	if s.Context != nil {
		cards = append(cards, card(th, "Gasto y «Horas»", spendRows(th, *s.Context, s.ContextAt, now)))
	}
	if len(s.Collectors) > 0 {
		cards = append(cards, card(th, "Harnesses", collectorRows(th, s.Collectors, now)))
	}
	b.WriteString(lipgloss.JoinVertical(lipgloss.Left, cards...))
	if news := RenderActivation(th, s.Activation); news != "" {
		b.WriteString("\n" + news)
	}
	return b.String()
}

// sendState es el estado del envío y, si está parado, qué hacer.
func sendState(th theme.Theme, s Status, now time.Time) []row {
	switch {
	case s.Blocked == nil && s.LoggedIn && s.DeviceID != "" && s.SessionServer == "":
		return []row{{"Estado", th.OK.Render(theme.IconDone + " enviando")}}
	case s.Blocked == nil:
		return []row{{"Estado", th.Muted.Render(theme.IconPending + " en espera de forge login")}}
	case s.Blocked.Reason == queue.BlockedNoAccess:
		return []row{
			{"Estado", th.Error.Render(theme.IconFail+" parado: tu cuenta no tiene acceso a Forge") + th.Muted.Render(" · "+theme.Ago(s.Blocked.Since, now))},
			{"Qué hacer", th.Text.Render("pide el rol forge-user a quien gestiona Forge")},
			{"", th.Text.Render("y después forge login · lo pendiente se conserva")},
		}
	case s.Blocked.Reason == queue.BlockedDeviceRevoked:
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

// spendRows es el gasto del mes por suscripción y, desde el día 25, los días
// sin confirmar y la cuenta atrás al cierre (D50, D100).
func spendRows(th theme.Theme, c api.MeContext, at, now time.Time) []row {
	rows := []row{}
	for _, sub := range c.Month.Subscriptions {
		rows = append(rows, row{truncateLabel(sub.Name), th.Text.Render(hint.EUR(sub.CostEUR))})
	}
	rows = append(rows, row{"Total " + c.Month.Period, th.OK.Render(hint.EUR(c.Month.TotalEUR)) + th.Muted.Render(" · al día "+theme.Ago(at, now))})
	if n := len(c.Unconfirmed); n > 0 {
		rows = append(rows, row{"Sin confirmar", th.Error.Render(theme.IconPending+" "+theme.Count(int64(n), "día", "días")) + th.Muted.Render(" · forge timesheet")})
	}
	if c.Close != nil {
		left := "pendiente"
		switch d := c.Close.DaysLeft; {
		case d == nil:
		case *d == 0:
			left = "hoy"
		case *d == 1:
			left = "mañana"
		default:
			left = "en " + theme.Count(int64(*d), "día", "días")
		}
		rows = append(rows, row{"Cierre " + c.Close.Period, th.Text.Render(left + " (" + c.Close.Target + ")")})
	}
	return rows
}

func truncateLabel(s string) string {
	r := []rune(s)
	if len(r) <= 13 {
		return s
	}
	return string(r[:12]) + "…"
}
