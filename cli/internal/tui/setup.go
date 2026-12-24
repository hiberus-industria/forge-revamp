package tui

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"charm.land/bubbles/v2/progress"
	"charm.land/bubbles/v2/spinner"
	tea "charm.land/bubbletea/v2"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/setup"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
)

// SetupDeps son los pasos de forge setup tras el login (la sesión ya está
// iniciada y la configuración de los harnesses, confirmada).
type SetupDeps struct {
	// ForgeHome es la ruta del centro Forge.
	ForgeHome string
	// Harnesses son los detectados.
	Harnesses []setup.Harness
	// Configure aplica la configuración; nil = la persona no quiso.
	Configure func() ([]string, error)
	// InstallService instala el servicio y espera al daemon; devuelve el
	// mecanismo («systemd --user»…).
	InstallService func(ctx context.Context) (string, error)
	// Watcher sigue el backfill que hace el daemon.
	Watcher *setup.Watcher
	// Timeout es lo máximo que se espera al backfill: después sigue solo.
	Timeout time.Duration
	// Poll es cada cuánto se mira el avance.
	Poll time.Duration
	// RedmineKey es cómo acabó el paso de la clave de Redmine (nil = no se
	// muestra).
	RedmineKey *setup.KeyOutcome
}

type stepState int

const (
	stepPending stepState = iota
	stepRunning
	stepDone
	stepWarn
	stepFailed
	// stepSkipped no se muestra.
	stepSkipped
)

type setupStep struct {
	title  string
	state  stepState
	detail string
}

const (
	stepHome = iota
	stepHarnesses
	stepRedmine
	stepConfig
	stepService
	stepBackfill
)

// SetupResult es cómo terminó setup.
type SetupResult struct {
	Progress setup.Progress
	// Failed: algún paso falló (el comando sale con 1).
	Failed bool
}

// RunSetup ejecuta los pasos con Bubble Tea en un terminal y en texto plano
// si no lo es (instalador sin terminal, CI).
func RunSetup(ctx context.Context, out io.Writer, deps SetupDeps) (SetupResult, error) {
	if deps.Poll == 0 {
		deps.Poll = 500 * time.Millisecond
	}
	if !theme.IsTerminal(out) {
		return runPlainSetup(ctx, out, theme.New(true), deps)
	}
	th := theme.New(true)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	m := newSetupModel(ctx, th, deps)
	m.cancel = cancel
	final, err := tea.NewProgram(m, tea.WithContext(ctx), tea.WithOutput(out)).Run()
	if err != nil {
		return SetupResult{}, fmt.Errorf("setup UI: %w", err)
	}
	fm, _ := final.(setupModel)
	return fm.result(), nil
}

type setupModel struct {
	ctx      context.Context
	cancel   context.CancelFunc
	th       theme.Theme
	deps     SetupDeps
	steps    []setupStep
	spin     spinner.Model
	bar      progress.Model
	progress setup.Progress
	started  time.Time
	done     bool
}

func newSetupModel(ctx context.Context, th theme.Theme, deps SetupDeps) setupModel {
	m := setupModel{
		ctx: ctx, th: th, deps: deps,
		spin: spinner.New(spinner.WithSpinner(spinner.Dot), spinner.WithStyle(th.Muted)),
		bar:  progress.New(progress.WithWidth(40), progress.WithColors(th.Ink), progress.WithFillCharacters('━', '─')),
		steps: []setupStep{
			{title: "Centro Forge", state: stepDone, detail: deps.ForgeHome},
			{title: "Harnesses", state: stepDone, detail: harnessList(deps.Harnesses)},
			redmineStep(deps.RedmineKey),
			{title: "Configuración de los harnesses"},
			{title: "Servicio"},
			{title: "Uso del mes"},
		},
	}
	if len(deps.Harnesses) == 0 {
		m.steps[stepHarnesses].state = stepWarn
	}
	m.steps[stepConfig].state = stepRunning
	return m
}

type (
	configDoneMsg struct {
		changed []string
		err     error
	}
	serviceDoneMsg struct {
		mechanism string
		err       error
	}
	progressMsg struct {
		p   setup.Progress
		err error
	}
)

func (m setupModel) Init() tea.Cmd {
	return tea.Batch(m.spin.Tick, tea.RequestBackgroundColor, m.configure())
}

func (m setupModel) configure() tea.Cmd {
	return func() tea.Msg {
		if m.deps.Configure == nil {
			return configDoneMsg{changed: nil, err: errSkipped}
		}
		ch, err := m.deps.Configure()
		return configDoneMsg{changed: ch, err: err}
	}
}

func (m setupModel) installService() tea.Cmd {
	return func() tea.Msg {
		mech, err := m.deps.InstallService(m.ctx)
		return serviceDoneMsg{mechanism: mech, err: err}
	}
}

func (m setupModel) poll(after time.Duration) tea.Cmd {
	return tea.Tick(after, func(time.Time) tea.Msg {
		p, err := m.deps.Watcher.Progress(m.ctx)
		return progressMsg{p: p, err: err}
	})
}

// errSkipped marca la configuración que la persona no quiso aplicar.
var errSkipped = errors.New("skipped")

func (m setupModel) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.BackgroundColorMsg:
		m.th = theme.New(msg.IsDark())
		m.spin.Style = m.th.Muted
	case tea.KeyPressMsg:
		if s := msg.String(); s == "ctrl+c" || s == "esc" || s == "q" {
			m.cancel()
			return m, tea.Quit
		}
	case spinner.TickMsg:
		var cmd tea.Cmd
		m.spin, cmd = m.spin.Update(msg)
		return m, cmd
	case configDoneMsg:
		m.steps[stepConfig] = configStep(m.steps[stepConfig], msg.changed, msg.err)
		m.steps[stepService].state = stepRunning
		return m, m.installService()
	case serviceDoneMsg:
		m.steps[stepService] = serviceStep(m.steps[stepService], msg.mechanism, msg.err)
		if m.steps[stepService].state == stepFailed {
			m.steps[stepBackfill].state, m.steps[stepBackfill].detail = stepWarn, "Sin daemon no se lee: ejecuta forge doctor --fix."
			m.done = true
			return m, tea.Quit
		}
		m.steps[stepBackfill].state = stepRunning
		m.started = time.Now()
		return m, m.poll(0)
	case progressMsg:
		return m.onProgress(msg)
	}
	return m, nil
}

func (m setupModel) onProgress(msg progressMsg) (tea.Model, tea.Cmd) {
	st := &m.steps[stepBackfill]
	if msg.err != nil {
		st.state, st.detail, m.done = stepFailed, msg.err.Error(), true
		return m, tea.Quit
	}
	m.progress = msg.p
	switch {
	case msg.p.Blocked != nil:
		st.state, st.detail, m.done = stepFailed, blockedText(msg.p.Blocked.Reason), true
		return m, tea.Quit
	case msg.p.Done():
		st.state, st.detail, m.done = stepDone, backfillText(msg.p), true
		return m, tea.Quit
	case time.Since(m.started) > m.deps.Timeout:
		st.state, st.detail, m.done = stepWarn, "Sigue en segundo plano: "+backfillText(msg.p)+" Mira el avance con forge status.", true
		return m, tea.Quit
	}
	return m, m.poll(m.deps.Poll)
}

func (m setupModel) View() tea.View {
	th := m.th
	var b strings.Builder
	b.WriteString(header(th, "setup"))
	for i, s := range m.steps {
		if s.state == stepSkipped {
			continue
		}
		b.WriteString(stepLine(th, s, m.spin.View()) + "\n")
		if i == stepBackfill && s.state == stepRunning {
			b.WriteString("    " + m.bar.ViewAs(m.progress.Fraction()) + "  " +
				th.Muted.Render(backfillCounts(m.progress)) + "\n")
		}
	}
	if m.done {
		b.WriteString("\n" + setupSummary(th, m.progress, m.steps))
	} else {
		b.WriteString("\n" + th.Muted.Render("Esc para salir: el daemon sigue solo") + "\n")
	}
	return tea.NewView(b.String())
}

func (m setupModel) result() SetupResult {
	r := SetupResult{Progress: m.progress}
	for _, s := range m.steps {
		if s.state == stepFailed {
			r.Failed = true
		}
	}
	return r
}

func stepLine(th theme.Theme, s setupStep, spin string) string {
	var icon string
	switch s.state {
	case stepPending:
		icon = th.Muted.Render(theme.IconPending)
	case stepRunning:
		icon = spin
	case stepDone:
		icon = th.OK.Render(theme.IconDone)
	case stepWarn:
		icon = th.Highlight.Render(theme.IconWarn)
	case stepFailed:
		icon = th.Error.Render(theme.IconFail)
	}
	line := "  " + icon + " " + th.Text.Render(s.title)
	if s.detail != "" && s.state != stepRunning {
		line += "\n" + indented(th.Muted, s.detail)
	}
	return line
}

// redmineStep es la línea de la clave de Redmine: posponible, así que sin
// clave queda como aviso, nunca como fallo.
func redmineStep(k *setup.KeyOutcome) setupStep {
	s := setupStep{title: "Clave de Redmine", state: stepDone}
	if k == nil {
		s.state = stepSkipped
		return s
	}
	s.detail = k.Detail
	if k.State != setup.KeySaved {
		s.state = stepWarn
	}
	return s
}

func harnessList(hs []setup.Harness) string {
	if len(hs) == 0 {
		return "Ninguno detectado: instala Claude Code, opencode, Copilot CLI o VS Code y ejecuta forge setup otra vez."
	}
	parts := make([]string, len(hs))
	for i, h := range hs {
		parts[i] = h.Name
		if h.Version != "" {
			parts[i] += " " + h.Version
		}
	}
	return strings.Join(parts, " · ")
}

func configStep(s setupStep, changed []string, err error) setupStep {
	switch {
	case errors.Is(err, errSkipped):
		s.state, s.detail = stepWarn, "Sin aplicar: forge doctor --fix la aplica cuando quieras."
	case len(changed) == 0 && err == nil:
		s.state, s.detail = stepDone, "Ya estaba lista."
	default:
		s.state = stepDone
		var lines []string
		if len(changed) > 0 {
			lines = append(lines, "Cambiado (con copia .forge-backup): "+strings.Join(changed, ", "))
		}
		manual, rest := harnesscfg.ByHand(err)
		for _, m := range manual { // lo arregla la persona, y setup sigue
			s.state, lines = stepWarn, append(lines, m.Help()+".")
		}
		for _, e := range rest {
			s.state, lines = stepFailed, append(lines, e.Error())
		}
		s.detail = strings.Join(lines, "\n")
	}
	return s
}

func serviceStep(s setupStep, mechanism string, err error) setupStep {
	if receiver := new(service.ReceiverError); errors.As(err, &receiver) { // el daemon sí está
		s.state, s.detail = stepWarn, receiver.Error()+"."
		return s
	}
	if err != nil {
		s.state, s.detail = stepFailed, err.Error()
		return s
	}
	s.state, s.detail = stepDone, mechanism+": Forge está en marcha y se relanza si cae."
	return s
}

func blockedText(reason string) string {
	switch reason {
	case queue.BlockedDeviceRevoked:
		return "Envío parado: dispositivo revocado. Ejecuta forge login."
	case queue.BlockedNoAccess:
		return "Envío parado. " + queue.NoAccessText + " y después ejecuta forge login."
	}
	return "Envío parado: sesión caducada. Ejecuta forge login."
}

func backfillCounts(p setup.Progress) string {
	return theme.Count(p.SentEvents(), "uso enviado", "usos enviados") + " · " + theme.Int(p.Pending) + " en cola"
}

// backfillText resume lo enviado desde el día 1 del mes.
func backfillText(p setup.Progress) string {
	if p.SentEvents() == 0 {
		return "Nada que enviar desde el día 1: lo que uses a partir de ahora llegará solo."
	}
	return theme.Count(p.SentEvents(), "uso enviado", "usos enviados") + " desde el día 1 del mes."
}

// setupSummary es la tarjeta final: lo enviado por harness con el coste que
// informa cada uno (la valoración la hace el servidor) y qué hacer después.
func setupSummary(th theme.Theme, p setup.Progress, steps []setupStep) string {
	var rows []row
	for _, t := range p.Sent {
		v := theme.Count(t.Events, "uso", "usos")
		if c := reportedCost(t.CostUSD, t.Credits); c != "" {
			v += th.Muted.Render(" · " + c)
		}
		rows = append(rows, row{harnesscfg.DisplayName(t.ToolKind), th.Text.Render(v)})
	}
	next := "forge status para ver el envío; forge doctor si algo no cuadra."
	for i, s := range steps {
		// La clave de Redmine pendiente, la configuración y el receptor ya dicen qué hacer en su
		// línea.
		if s.state == stepFailed || s.state == stepWarn && i != stepRedmine && i != stepConfig && i != stepService {
			next = "forge doctor te dice qué falta y forge doctor --fix lo arregla."
		}
	}
	rows = append(rows, row{"Siguiente", th.Text.Render(next)})
	return card(th, "Listo", rows) + "\n"
}

// reportedCost es el coste que informa el propio harness (opencode en USD,
// Copilot en créditos); Claude Code no lo da y lo valora el servidor.
func reportedCost(usd, credits float64) string {
	var parts []string
	if usd > 0 {
		parts = append(parts, money(usd)+" $ según el harness")
	}
	if credits > 0 {
		parts = append(parts, money(credits)+" créditos")
	}
	return strings.Join(parts, " · ")
}

// money formatea con dos decimales en es-ES (1.234,56).
func money(v float64) string {
	cents := int64(v*100 + 0.5)
	return theme.Int(cents/100) + "," + fmt.Sprintf("%02d", cents%100)
}

// runPlainSetup es setup sin terminal: una línea por paso.
func runPlainSetup(ctx context.Context, out io.Writer, th theme.Theme, deps SetupDeps) (SetupResult, error) {
	m := newSetupModel(ctx, th, deps)
	show := func(i int) {
		if m.steps[i].state != stepSkipped {
			theme.Print(out, stepLine(th, m.steps[i], "…")+"\n")
		}
	}
	show(stepHome)
	show(stepHarnesses)
	show(stepRedmine)

	var cerr error
	var changed []string
	if deps.Configure == nil {
		cerr = errSkipped
	} else {
		changed, cerr = deps.Configure()
	}
	m.steps[stepConfig] = configStep(m.steps[stepConfig], changed, cerr)
	show(stepConfig)

	mech, err := deps.InstallService(ctx)
	m.steps[stepService] = serviceStep(m.steps[stepService], mech, err)
	show(stepService)
	if m.steps[stepService].state == stepFailed {
		m.steps[stepBackfill].state, m.steps[stepBackfill].detail = stepWarn, "Sin daemon no se lee: ejecuta forge doctor --fix."
		show(stepBackfill)
		return m.result(), nil
	}

	m.started = time.Now()
	m.steps[stepBackfill].state = stepRunning
	theme.Print(out, "  … Uso del mes: esperando al daemon (lee desde el día 1)\n")
	for !m.done {
		p, err := deps.Watcher.Progress(ctx)
		next, _ := m.onProgress(progressMsg{p: p, err: err})
		m = next.(setupModel)
		if m.done {
			break
		}
		select {
		case <-ctx.Done():
			return m.result(), ctx.Err()
		case <-time.After(deps.Poll):
		}
	}
	show(stepBackfill)
	theme.Print(out, "\n"+setupSummary(th, m.progress, m.steps))
	return m.result(), nil
}
