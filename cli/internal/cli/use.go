package cli

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"charm.land/huh/v2"
	"github.com/spf13/cobra"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/browser"
	"github.com/hiberus-industria/forge/cli/internal/credentials"
	"github.com/hiberus-industria/forge/cli/internal/ctxcache"
	"github.com/hiberus-industria/forge/cli/internal/device"
	"github.com/hiberus-industria/forge/cli/internal/hint"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
	"github.com/hiberus-industria/forge/cli/internal/translate"
	"github.com/hiberus-industria/forge/cli/internal/tui"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
)

// online es lo que necesitan los comandos con red de la persona (forge use,
// forge timesheet): el centro, el cliente con el token vigente y el
// dispositivo.
type online struct {
	local
	client   *api.Client
	deviceID string
}

func openOnline(ctx context.Context) (online, error) {
	l, err := openLocal()
	if err != nil {
		return online{}, err
	}
	if _, err := l.credentials().Load(); err != nil {
		return online{}, fmt.Errorf("no hay sesión: ejecuta forge login (%w)", err)
	}
	o := online{local: l, client: api.New(l.server, credentials.CurrentSource{Store: l.credentials(), Server: l.server})}
	db, err := statedb.Open(ctx, l.home.StateDB())
	if err != nil {
		return o, err
	}
	defer func() { _ = db.Close() }()
	if o.deviceID, err = optional(device.ID(ctx, db)); err != nil {
		return o, err
	}
	return o, nil
}

// apiError traduce los fallos esperados de la API a un mensaje para la persona.
func apiError(err error) error {
	var h *api.HTTPError
	switch {
	case errors.Is(err, api.ErrUnauthorized):
		return errNoSession
	case errors.Is(err, credentials.ErrOtherServer):
		return errors.New("tu sesión es de otro servidor de Forge: ejecuta forge login")
	case errors.As(err, &h) && h.Problem.Detail != "":
		return fmt.Errorf("%s: %s", h.Problem.Title, h.Problem.Detail)
	case errors.As(err, &h) && h.Problem.Title != "":
		return errors.New(h.Problem.Title)
	}
	return err
}

func newUseCmd() *cobra.Command {
	var until string
	var clearIt bool
	cmd := &cobra.Command{
		Use:   "use [tarea o issue]",
		Short: "Imputa lo que hagas ahora a una tarea de Redmine o a una issue (hasta el final del día)",
		Long: "Fija el contexto activo: todo el uso de IA de este equipo va a esa tarea o issue hasta " +
			"--until o, por defecto, hasta el final del día (D157). Sin argumentos abre un selector con " +
			"las recientes y las tuyas; con un texto o un número (#4821, 56) busca. --clear lo quita.",
		Example: "  forge use\n  forge use 4821\n  forge use \"pantalla de login\" --until 18:00\n  forge use --clear",
		Args:    cobra.MaximumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			o, err := openOnline(ctx)
			if err != nil {
				return err
			}
			out := cmd.OutOrStdout()
			if clearIt {
				if err := o.client.ClearActiveContext(ctx); err != nil {
					return apiError(err)
				}
				refreshHere(ctx, o)
				theme.Print(out, "Contexto activo quitado: lo que hagas va otra vez por la rama o a «Horas».")
				return nil
			}
			end, err := parseUntil(until, time.Now())
			if err != nil {
				return err
			}
			query := ""
			if len(args) == 1 {
				query = strings.TrimPrefix(strings.TrimSpace(args[0]), "#")
			}
			target, err := chooseTarget(ctx, o.client, query)
			if err != nil {
				return err
			}
			active := api.ActiveContext{Until: end, DeviceID: o.deviceID}
			if target.Kind == "work_item" {
				active.WorkItemID = target.ID
			} else {
				active.ChargeCodeID = target.ID
			}
			got, err := o.client.SetActiveContext(ctx, active)
			if err != nil {
				return apiError(err)
			}
			refreshHere(ctx, o)
			theme.Print(out, fmt.Sprintf("Ahora con %s hasta %s.", targetLabel(target), untilLabel(got, time.Now())))
			return nil
		},
	}
	cmd.Flags().StringVar(&until, "until", "", "hasta cuándo: 18:00, 2h, o fecha y hora RFC 3339 (por defecto, el final del día)")
	cmd.Flags().BoolVar(&clearIt, "clear", false, "quita el contexto activo")
	return cmd
}

// parseUntil admite «18:00» (hoy, en hora local), una duración («2h») o RFC
// 3339. Vacío = sin --until (el servidor pone el final del día).
func parseUntil(v string, now time.Time) (time.Time, error) {
	v = strings.TrimSpace(v)
	if v == "" {
		return time.Time{}, nil
	}
	if d, err := time.ParseDuration(v); err == nil && d > 0 {
		return now.Add(d), nil
	}
	if t, err := time.ParseInLocation("15:04", v, now.Location()); err == nil {
		at := time.Date(now.Year(), now.Month(), now.Day(), t.Hour(), t.Minute(), 0, 0, now.Location())
		if !at.After(now) {
			return time.Time{}, fmt.Errorf("--until %s ya ha pasado", v)
		}
		return at, nil
	}
	if t, err := time.Parse(time.RFC3339, v); err == nil {
		return t, nil
	}
	return time.Time{}, fmt.Errorf("--until %q: usa 18:00, 2h o fecha y hora RFC 3339", v)
}

func untilLabel(t, now time.Time) string {
	m, today := t.In(translate.Madrid), now.In(translate.Madrid)
	endOfDay := time.Date(today.Year(), today.Month(), today.Day()+1, 0, 0, 0, 0, translate.Madrid)
	switch {
	case m.Equal(endOfDay):
		return "el final del día"
	case m.Year() == today.Year() && m.YearDay() == today.YearDay():
		return "las " + m.Format("15:04")
	default:
		return "el " + m.Format("02/01 a las 15:04")
	}
}

// chooseTarget elige la tarea o la issue: la única que encaja con query, o
// con un selector en un terminal.
func chooseTarget(ctx context.Context, client *api.Client, query string) (api.AssignTarget, error) {
	found, err := client.AssignTargets(ctx, query)
	if err != nil {
		return api.AssignTarget{}, apiError(err)
	}
	options := append(append(found.Recent, found.Assigned...), found.Results...)
	if len(options) == 0 {
		if query == "" {
			return api.AssignTarget{}, errors.New("no hay tareas recientes ni asignadas: busca una con forge use <texto o número>")
		}
		return api.AssignTarget{}, fmt.Errorf("nada encaja con %q en tus proyectos ni en las issues", query)
	}
	if query != "" && len(options) == 1 {
		return options[0], nil
	}
	if !interactive() {
		var b strings.Builder
		for _, t := range options {
			b.WriteString("\n  " + targetLabel(t))
		}
		return api.AssignTarget{}, fmt.Errorf("hay %d opciones; afina la búsqueda:%s", len(options), b.String())
	}
	opts := make([]huh.Option[int], len(options))
	for i, t := range options {
		opts[i] = huh.NewOption(targetLabel(t), i)
	}
	choice := 0
	err = huh.NewForm(huh.NewGroup(
		huh.NewSelect[int]().Title("¿Con qué estás ahora?").Description("/ para filtrar").
			Options(opts...).Filtering(true).Value(&choice),
	)).WithTheme(huh.ThemeFunc(huh.ThemeBase)).RunWithContext(ctx)
	if errors.Is(err, huh.ErrUserAborted) {
		return api.AssignTarget{}, tui.SilentError{Err: err}
	}
	if err != nil {
		return api.AssignTarget{}, fmt.Errorf("choose target: %w", err)
	}
	return options[choice], nil
}

// targetLabel es «#4821 Diseño de la SPA (Forge)» o «picking#56 Login».
func targetLabel(t api.AssignTarget) string {
	if t.Kind == "work_item" {
		repo := t.Repository[strings.LastIndex(t.Repository, "/")+1:]
		label := fmt.Sprintf("%s#%s %s", repo, strings.Trim(string(t.Number), `"`), t.Title)
		if t.ChargeCode != nil && t.ChargeCode.Number != nil {
			label += " → #" + *t.ChargeCode.Number
		} else if t.ChargeCode == nil {
			label += " (sin tarea)"
		}
		return label
	}
	var number string
	if len(t.Number) > 0 && string(t.Number) != "null" {
		_ = json.Unmarshal(t.Number, &number)
	}
	label := t.Name
	if number != "" {
		label = "#" + number + " " + label
	}
	if t.ProjectName != "" {
		label += " (" + t.ProjectName + ")"
	}
	return label
}

// refreshHere pide el contexto del directorio actual y lo guarda: la
// statusline cambia en el acto. Sin red, marca la caché como caducada.
func refreshHere(ctx context.Context, o online) {
	cache := ctxcache.New(o.home.State())
	dir, _ := os.Getwd()
	q := workQuery(ctx, dir)
	_ = cache.Want(q)
	mc, err := o.client.Context(ctx, api.ContextQuery{Repo: q.Repo, Branch: q.Branch, DeviceID: o.deviceID})
	if err != nil {
		_ = cache.Invalidate(ctx)
		return
	}
	if err := cache.Put(ctx, q, mc); err != nil {
		return
	}
	// Las demás ramas pueden cambiar también: el daemon las rehace.
	_ = cache.Update(ctx, func(f *ctxcache.File) {
		for k, e := range f.Entries {
			if k != q.Key() {
				e.Stale = true
				f.Entries[k] = e
			}
		}
	})
}

func newTimesheetCmd() *cobra.Command {
	var noBrowser bool
	cmd := &cobra.Command{
		Use:   "timesheet [AAAA-MM-DD]",
		Short: "Resumen de un día de «Horas» y lo abre en el navegador",
		Long:  "Sin fecha, el día pendiente más antiguo (o hoy si no hay). Muestra las líneas por tarea y lo que queda «Sin tarea», y abre «Horas» en la web para revisarlo y confirmarlo.",
		Args:  cobra.MaximumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			o, err := openOnline(ctx)
			if err != nil {
				return err
			}
			day := ""
			if len(args) == 1 {
				if _, err := time.Parse(time.DateOnly, args[0]); err != nil {
					return fmt.Errorf("fecha no válida %q: AAAA-MM-DD", args[0])
				}
				day = args[0]
			} else if day, err = oldestPending(ctx, o.client, time.Now()); err != nil {
				return apiError(err)
			}
			sheet, err := o.client.Timesheet(ctx, day)
			if err != nil {
				return apiError(err)
			}
			theme.Print(cmd.OutOrStdout(), timesheetText(sheet))
			url := strings.TrimRight(o.server, "/") + "/timesheet?day=" + day
			if noBrowser || browser.Open(url) != nil {
				theme.Print(cmd.OutOrStdout(), "Revísalo en "+url)
			}
			return nil
		},
	}
	cmd.Flags().BoolVar(&noBrowser, "no-browser", false, "no abre el navegador")
	return cmd
}

// oldestPending es el día pasado sin confirmar más antiguo, desde el día 1 del
// mes anterior (como el contador de «Horas»); si no hay, hoy.
func oldestPending(ctx context.Context, client *api.Client, now time.Time) (string, error) {
	today := now.In(translate.Madrid)
	from := time.Date(today.Year(), today.Month()-1, 1, 0, 0, 0, 0, translate.Madrid)
	yesterday := today.AddDate(0, 0, -1)
	days, err := client.TimesheetDays(ctx, from.Format(time.DateOnly), yesterday.Format(time.DateOnly))
	if err != nil {
		return "", err
	}
	for _, d := range days {
		if d.Status == "open" {
			return d.Day, nil
		}
	}
	return today.Format(time.DateOnly), nil
}

func timesheetText(d api.TimesheetDay) string {
	var b strings.Builder
	status := map[string]string{"confirmed": "confirmado", "open": "sin confirmar"}[d.Status]
	if status == "" || len(d.Lines) == 0 && len(d.Unassigned.Groups) == 0 {
		status = "sin actividad"
	}
	fmt.Fprintf(&b, "«Horas» del %s · %s\n", d.Day, status)
	for _, l := range d.Lines {
		name := "(tarea)"
		if l.ChargeCode != nil {
			name = l.ChargeCode.Name
			if l.ChargeCode.Number != nil {
				name = "#" + *l.ChargeCode.Number + " " + name
			}
		}
		fmt.Fprintf(&b, "  ◆ %-40s %5s  %s\n", truncate(name, 40), hoursLabel(l.Minutes), hint.EUR(l.CostEUR))
	}
	for _, g := range d.Unassigned.Groups {
		where := "sin carpeta"
		switch {
		case g.Repository != nil:
			where = *g.Repository
			if g.Branch != nil {
				where += " · " + *g.Branch
			}
		case g.Path != nil:
			where = *g.Path
		}
		fmt.Fprintf(&b, "  ◇ %-40s %5s  %s\n", truncate("Sin tarea: "+where, 40), theme.Count(int64(g.Uses), "uso", "usos"), hint.EUR(g.CostEUR))
	}
	if len(d.Lines) == 0 && len(d.Unassigned.Groups) == 0 {
		b.WriteString("  Sin uso de IA ese día.\n")
	}
	return strings.TrimRight(b.String(), "\n")
}

func hoursLabel(minutes int) string { return fmt.Sprintf("%d:%02d", minutes/60, minutes%60) }

func truncate(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n-1]) + "…"
}
