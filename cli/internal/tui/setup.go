package tui

import (
	"context"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"

	"charm.land/bubbles/v2/spinner"
	tea "charm.land/bubbletea/v2"

	"github.com/hiberus-industria/forge/cli/internal/activation"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/setup"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
)

// SetupDeps son los pasos de forge setup tras el login (la sesión ya está
// iniciada y la configuración de las herramientas, confirmada).
type SetupDeps struct {
	// ForgeHome es la ruta del centro Forge.
	ForgeHome string
	// Harnesses son las herramientas detectadas.
	Harnesses []setup.Harness
	// InstallService instala el servicio, espera al daemon y comprueba que el puerto
	// atiende; devuelve el mecanismo («systemd --user»…).
	InstallService func(ctx context.Context) (string, error)
	// Configure activa las herramientas; nil = la persona no quiso. Solo se llama si el
	// puerto atiende.
	Configure func(ctx context.Context) (activation.Report, error)
	// Counting dice quién cuenta el uso si la persona no quiso. Se llama tras InstallService.
	Counting func() activation.Counting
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
	stepService
	stepConfig
)

// SetupResult es cómo terminó setup.
type SetupResult struct {
	// Report es cómo han quedado las herramientas.
	Report activation.Report
	// Failed: algún paso falló (el comando sale con 1).
	Failed bool
}

// RunSetup ejecuta los pasos con Bubble Tea en un terminal y en texto plano
// si no lo es (instalador sin terminal, CI).
func RunSetup(ctx context.Context, out io.Writer, deps SetupDeps) (SetupResult, error) {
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
	ctx    context.Context
	cancel context.CancelFunc
	th     theme.Theme
	deps   SetupDeps
	steps  []setupStep
	spin   spinner.Model
	report activation.Report
	done   bool
}

func newSetupModel(ctx context.Context, th theme.Theme, deps SetupDeps) setupModel {
	m := setupModel{
		ctx: ctx, th: th, deps: deps,
		spin: spinner.New(spinner.WithSpinner(spinner.Dot), spinner.WithStyle(th.Muted)),
		steps: []setupStep{
			{title: "Centro Forge", state: stepDone, detail: deps.ForgeHome},
			{title: "Herramientas", state: stepDone, detail: harnessList(deps.Harnesses)},
			redmineStep(deps.RedmineKey),
			{title: "Servicio", state: stepRunning},
			{title: "Telemetría de las herramientas"},
		},
	}
	if len(deps.Harnesses) == 0 {
		m.steps[stepHarnesses].state = stepWarn
	}
	return m
}

type (
	serviceDoneMsg struct {
		mechanism string
		err       error
	}
	configDoneMsg struct {
		report activation.Report
		err    error
	}
)

func (m setupModel) Init() tea.Cmd {
	return tea.Batch(m.spin.Tick, tea.RequestBackgroundColor, m.installService())
}

func (m setupModel) installService() tea.Cmd {
	return func() tea.Msg {
		mech, err := m.deps.InstallService(m.ctx)
		return serviceDoneMsg{mechanism: mech, err: err}
	}
}

func (m setupModel) configure() tea.Cmd {
	return func() tea.Msg {
		r, err := m.deps.Configure(m.ctx)
		return configDoneMsg{report: r, err: err}
	}
}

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
	case serviceDoneMsg:
		if m.onService(msg); m.done {
			return m, tea.Quit
		}
		return m, m.configure()
	case configDoneMsg:
		m.onConfig(msg)
		return m, tea.Quit
	}
	return m, nil
}

// onService anota el servicio. Sin puerto no se configura ninguna herramienta: su uso se
// perdería.
func (m *setupModel) onService(msg serviceDoneMsg) {
	m.steps[stepService] = serviceStep(m.steps[stepService], msg.mechanism, msg.err)
	config := &m.steps[stepConfig]
	switch {
	case m.steps[stepService].state == stepFailed:
		config.state, config.detail, m.done = stepWarn, "Sin configurar: antes tiene que funcionar el servicio.", true
	case m.deps.Configure == nil:
		config.state, config.detail, m.done = stepWarn, declined(m.deps.Counting()), true
	case msg.err != nil:
		config.state, config.detail, m.done = stepWarn, "Sin configurar: antes tiene que atender el puerto. Forge lo vuelve a intentar solo.", true
	default:
		config.state = stepRunning
	}
}

// declined es lo que pasa con el uso de las herramientas cuando la persona no quiere que Forge las
// configure.
func declined(c activation.Counting) string {
	const how = "\nPara configurarlas: forge doctor --fix."
	switch c {
	case activation.Collectors:
		return "Sin configurar, como has pedido: Forge sigue leyendo su uso como hasta ahora." + how
	case activation.Tools:
		return "No se ha cambiado nada: Forge sigue contando las que ya estaban configuradas."
	case activation.Nobody:
	}
	return "Sin configurar, como has pedido: Forge no cuenta su uso." + how
}

func (m *setupModel) onConfig(msg configDoneMsg) {
	m.report, m.done = msg.report, true
	m.steps[stepConfig] = configStep(m.steps[stepConfig], msg.report, msg.err)
}

func (m setupModel) View() tea.View {
	th := m.th
	var b strings.Builder
	b.WriteString(header(th, "setup"))
	for _, s := range m.steps {
		if s.state == stepSkipped {
			continue
		}
		b.WriteString(stepLine(th, s, m.spin.View()) + "\n")
	}
	if !m.done {
		b.WriteString("\n" + th.Muted.Render("Esc para salir: Forge sigue solo") + "\n")
	}
	return tea.NewView(b.String())
}

func (m setupModel) result() SetupResult {
	r := SetupResult{Report: m.report}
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
		return "Ninguna detectada: instala Claude Code, Codex, Copilot CLI, opencode o VS Code y ejecuta forge setup otra vez."
	}
	parts := make([]string, len(hs))
	for i, h := range hs {
		parts[i] = h.Name
	}
	return strings.Join(parts, " · ")
}

// configStep resume cómo han quedado las herramientas; el detalle, con sus ficheros, lo da
// RenderActivation al terminar.
func configStep(s setupStep, r activation.Report, err error) setupStep {
	if err != nil {
		s.state, s.detail = stepFailed, err.Error()
		return s
	}
	s.state, s.detail = stepDone, "Ninguna que configurar."
	if r.InBackground {
		s.state = stepWarn
	}
	var ready []string
	for _, t := range r.Tools {
		switch state, _ := toolText(t); state {
		case stepDone:
			ready = append(ready, harnesscfg.DisplayName(t.Kind))
		case stepFailed:
			s.state = stepFailed
		default:
			if s.state == stepDone {
				s.state = stepWarn
			}
		}
	}
	switch {
	case len(ready) > 0:
		s.detail = "Listas: " + strings.Join(ready, ", ") + "."
	case len(r.Tools) > 0 || r.InBackground:
		s.detail = "Ninguna lista todavía."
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

// RenderSetupEnd cierra forge setup: cómo ha quedado cada herramienta, lo que Forge no puede
// contar y qué hacer después.
func RenderSetupEnd(th theme.Theme, res SetupResult, hs []setup.Harness) string {
	out := RenderActivation(th, res.Report)
	has := func(kind string) bool {
		return slices.ContainsFunc(hs, func(h setup.Harness) bool { return h.Kind == kind })
	}
	var limits []string
	if has("copilot_vscode") {
		limits = append(limits, "VS Code conectado a otro equipo por SSH (Remote-SSH).")
	}
	if has("opencode") {
		limits = append(limits, "opencode run, si no has abierto opencode desde este setup o el arranque.")
	}
	if len(limits) > 0 {
		out += "\n" + th.Title.Render("Lo que Forge no cuenta") + "\n"
		for _, l := range limits {
			out += indented(th.Text, l) + "\n"
		}
	}
	next := "forge status para ver el envío; forge doctor si algo no cuadra."
	if res.Failed {
		next = "forge doctor dice qué falta y qué hacer."
	}
	return out + "\n" + card(th, "Listo", []row{{"Siguiente", th.Text.Render(next)}}) + "\n"
}

// runPlainSetup es setup sin terminal: una línea por paso.
func runPlainSetup(ctx context.Context, out io.Writer, th theme.Theme, deps SetupDeps) (SetupResult, error) {
	m := newSetupModel(ctx, th, deps)
	show := func(steps ...int) {
		for _, i := range steps {
			if m.steps[i].state != stepSkipped {
				theme.Print(out, stepLine(th, m.steps[i], "…")+"\n")
			}
		}
	}
	show(stepHome, stepHarnesses, stepRedmine)
	mech, err := deps.InstallService(ctx)
	m.onService(serviceDoneMsg{mechanism: mech, err: err})
	show(stepService)
	if !m.done {
		r, err := deps.Configure(ctx)
		m.onConfig(configDoneMsg{report: r, err: err})
	}
	show(stepConfig)
	return m.result(), nil
}
