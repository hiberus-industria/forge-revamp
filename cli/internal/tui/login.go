// Package tui son las pantallas de forge (Bubble Tea y Lip Gloss) sobre los
// flujos de internal/: la lógica no vive aquí.
package tui

import (
	"context"
	"fmt"
	"io"
	"strings"

	"charm.land/bubbles/v2/spinner"
	tea "charm.land/bubbletea/v2"
	"charm.land/lipgloss/v2"

	"github.com/hiberus-industria/forge/cli/internal/auth"
	"github.com/hiberus-industria/forge/cli/internal/login"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
)

var stepText = map[login.Step]string{
	login.StepConnect:        "Conectando con Forge…",
	login.StepWaitBrowser:    "Esperando a que confirmes en el navegador…",
	login.StepCheckAccount:   "Comprobando tu cuenta…",
	login.StepRegisterDevice: "Registrando este equipo…",
}

// RunLogin ejecuta el login con la UI adecuada: Bubble Tea en un terminal y
// texto plano si no lo es (CI, tuberías).
func RunLogin(ctx context.Context, out io.Writer, deps login.Deps) error {
	if !theme.IsTerminal(out) {
		return runPlainLogin(ctx, out, theme.New(true), deps)
	}
	// El fondo real llega con tea.BackgroundColorMsg.
	th := theme.New(true)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	m := loginModel{th: th, cancel: cancel, step: login.StepConnect,
		spin: spinner.New(spinner.WithSpinner(spinner.Dot), spinner.WithStyle(th.Muted))}
	p := tea.NewProgram(m, tea.WithContext(ctx), tea.WithOutput(out))
	go func() {
		res, err := login.Run(ctx, deps, teaUI{p})
		p.Send(loginDoneMsg{res: res, err: err})
	}()
	final, err := p.Run()
	if fm, ok := final.(loginModel); ok && fm.err != nil {
		return SilentError{fm.err}
	}
	if err != nil {
		return fmt.Errorf("login UI: %w", err)
	}
	return nil
}

// SilentError es un error que la UI ya ha mostrado: el comando solo sale con 1.
type SilentError struct{ Err error }

func (e SilentError) Error() string { return e.Err.Error() }
func (e SilentError) Unwrap() error { return e.Err }

type (
	stepMsg login.Step
	codeMsg struct {
		code   auth.DeviceCode
		opened bool
	}
	loginDoneMsg struct {
		res login.Result
		err error
	}
)

type teaUI struct{ p *tea.Program }

func (u teaUI) Step(s login.Step) { u.p.Send(stepMsg(s)) }
func (u teaUI) ShowCode(c auth.DeviceCode, opened bool) {
	u.p.Send(codeMsg{code: c, opened: opened})
}

type loginModel struct {
	th     theme.Theme
	cancel context.CancelFunc
	spin   spinner.Model
	step   login.Step
	code   *codeMsg
	res    *login.Result
	err    error
}

func (m loginModel) Init() tea.Cmd { return tea.Batch(m.spin.Tick, tea.RequestBackgroundColor) }

func (m loginModel) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.BackgroundColorMsg:
		m.th = theme.New(msg.IsDark())
		m.spin.Style = m.th.Muted
	case tea.KeyPressMsg:
		if s := msg.String(); s == "ctrl+c" || s == "esc" || s == "q" {
			m.cancel()
			m.err = context.Canceled
			return m, tea.Quit
		}
	case stepMsg:
		m.step = login.Step(msg)
	case codeMsg:
		m.code = &msg
	case loginDoneMsg:
		if msg.err != nil {
			m.err = msg.err
		} else {
			m.res = &msg.res
		}
		return m, tea.Quit
	case spinner.TickMsg:
		var cmd tea.Cmd
		m.spin, cmd = m.spin.Update(msg)
		return m, cmd
	}
	return m, nil
}

func (m loginModel) View() tea.View {
	th := m.th
	var b strings.Builder
	b.WriteString(header(th, "iniciar sesión"))
	if m.code != nil && m.res == nil {
		b.WriteString(codeCard(th, m.code.code, m.code.opened) + "\n\n")
	}
	switch {
	case m.err != nil:
		b.WriteString(th.Error.Render(theme.IconFail+" "+login.Explain(m.err)) + "\n")
	case m.res != nil:
		b.WriteString(doneLines(th, *m.res))
	default:
		b.WriteString(m.spin.View() + " " + th.Text.Render(stepText[m.step]) + "\n")
		b.WriteString(th.Muted.Render("Esc para cancelar") + "\n")
	}
	return tea.NewView(b.String())
}

func header(th theme.Theme, what string) string {
	return "\n" + th.Brand.Render("forge") + th.Muted.Render(" · "+what) + "\n\n"
}

// codeCard es el código grande: espaciado, sobre el subrayador, en una tarjeta.
func codeCard(th theme.Theme, code auth.DeviceCode, opened bool) string {
	intro := "Abre esta dirección y confirma el código:"
	if opened {
		intro = "Se ha abierto el navegador. Confirma que ves este código:"
	}
	big := th.Highlight.Padding(1, 3).Render(strings.Join(strings.Split(code.UserCode, ""), " "))
	body := lipgloss.JoinVertical(lipgloss.Left,
		th.Text.Render(intro),
		th.Code.Render(code.BrowserURL()),
		"",
		big,
	)
	return th.Card.Padding(1, 2).Render(body)
}

func doneLines(th theme.Theme, r login.Result) string {
	who := r.Email
	if r.Name != "" {
		who = r.Name + " (" + r.Email + ")"
	}
	return th.OK.Render(theme.IconDone+" Sesión iniciada como "+who) + "\n" +
		th.OK.Render(theme.IconDone+" Equipo registrado: "+r.DeviceLabel) + th.Muted.Render(" · "+r.Server) + "\n" +
		th.Muted.Render("El daemon enviará lo pendiente en su próxima pasada.") + "\n"
}

// --- Texto plano ---

type plainUI struct {
	out io.Writer
	th  theme.Theme
}

func (u plainUI) Step(s login.Step) { theme.Print(u.out, u.th.Muted.Render(stepText[s])) }
func (u plainUI) ShowCode(c auth.DeviceCode, _ bool) {
	theme.Print(u.out, "Abre "+c.BrowserURL()+" y confirma el código "+u.th.Highlight.Render(c.UserCode))
}

func runPlainLogin(ctx context.Context, out io.Writer, th theme.Theme, deps login.Deps) error {
	res, err := login.Run(ctx, deps, plainUI{out: out, th: th})
	if err != nil {
		theme.Print(out, th.Error.Render(theme.IconFail+" "+login.Explain(err)))
		return SilentError{err}
	}
	theme.Print(out, strings.TrimRight(doneLines(th, res), "\n"))
	return nil
}
