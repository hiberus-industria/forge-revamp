package cli

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/hiberus-industria/forge/cli/internal/collect/claudecode"
	"github.com/hiberus-industria/forge/cli/internal/ctxcache"
	"github.com/hiberus-industria/forge/cli/internal/gitctx"
	claudecfg "github.com/hiberus-industria/forge/cli/internal/harnesscfg/claudecode"
	"github.com/hiberus-industria/forge/cli/internal/hint"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
)

// workQuery es el repo canónico y la rama de un directorio de trabajo, leídos
// de .git sin lanzar git (cabe en los 50 ms de la statusline). Los alias de
// host SSH no se traducen (`ssh -G` es lento): ese repo sale «sin tarea».
func workQuery(ctx context.Context, dir string) ctxcache.Query {
	repo, err := gitctx.Find(dir)
	if err != nil {
		return ctxcache.Query{}
	}
	var q ctxcache.Query
	if remote, err := repo.OriginURL(); err == nil {
		if canonical, err := gitctx.CanonicalRepo(ctx, remote, nil); err == nil {
			q.Repo = canonical
		}
	}
	if q.Repo == "" {
		return ctxcache.Query{} // sin origin no hay issue por rama
	}
	q.Branch, _ = repo.CurrentBranch()
	return q
}

// hintClock da la hora de los avisos (tests: una fija).
var hintClock = time.Now

// readHint lee la caché y compone los avisos para dir, sin red, y anota la
// clave para que el daemon la mantenga al día.
func readHint(ctx context.Context, h home.Home, dir string, contextPct *float64) (hint.Result, ctxcache.Query) {
	q := workQuery(ctx, dir)
	cache := ctxcache.New(h.State())
	file, err := cache.Read()
	if err != nil {
		file = ctxcache.File{Entries: map[string]ctxcache.Entry{}}
	}
	_ = cache.Want(q) // si no se puede anotar, el daemon no la refresca: no es un fallo
	return hint.Compose(hint.Facts{Cache: file, Query: q, ContextPct: contextPct}, hintClock()), q
}

func newContextCmd() *cobra.Command {
	var asJSON bool
	cmd := &cobra.Command{
		Use:   "context",
		Short: "Tarea a la que va lo que haces aquí, gasto de hoy y avisos (sin red)",
		Long: "Muestra la tarea a la que se imputa el uso de IA en el repo y la rama actuales (o el " +
			"contexto activo de forge use), el gasto de hoy, los días sin confirmar y los recolectores " +
			"en pausa. Lo lee de la caché del daemon, sin red. --json lo usa el plugin de opencode.",
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			h, err := home.Default()
			if err != nil {
				return err
			}
			dir, err := os.Getwd()
			if err != nil {
				return fmt.Errorf("current directory: %w", err)
			}
			r, q := readHint(cmd.Context(), h, dir, nil)
			if asJSON {
				return writeJSON(cmd.OutOrStdout(), struct {
					Repo   string `json:"repo"`
					Branch string `json:"branch"`
					hint.Result
				}{q.Repo, q.Branch, r})
			}
			theme.Print(cmd.OutOrStdout(), strings.TrimRight(contextText(r, q), "\n"))
			return nil
		},
	}
	cmd.Flags().BoolVar(&asJSON, "json", false, "salida en JSON")
	return cmd
}

func writeJSON(w io.Writer, v any) error {
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return fmt.Errorf("write JSON: %w", err)
	}
	return nil
}

// contextText es la salida de forge context para la persona.
func contextText(r hint.Result, q ctxcache.Query) string {
	var b strings.Builder
	where := "fuera de un repo"
	if q.Repo != "" {
		where = q.Repo
		if q.Branch != "" {
			where += " · " + q.Branch
		}
	}
	fmt.Fprintf(&b, "Aquí: %s\n", where)
	switch {
	case !r.Known && r.Context == nil:
		b.WriteString("Aún no hay datos: el daemon los pide en unos segundos (forge status si no llegan).\n")
		return b.String()
	case !r.Known:
		b.WriteString("Tarea: el daemon la está pidiendo; vuelve a mirar en unos segundos.\n")
	default:
		t := r.Context.Target
		if t.ChargeCode != nil {
			number := ""
			if t.ChargeCode.Number != nil {
				number = "#" + *t.ChargeCode.Number + " "
			}
			via := "por la issue de la rama"
			if t.Source != nil && *t.Source == "active_context" {
				via = "por forge use"
			}
			fmt.Fprintf(&b, "Tarea: %s%s (%s · %s), %s\n", number, t.ChargeCode.Name, t.ChargeCode.ProjectName, t.ChargeCode.ClientName, via)
		} else {
			b.WriteString("Tarea: sin tarea (se asigna en «Horas» o con forge use)\n")
		}
		if t.WorkItem != nil {
			fmt.Fprintf(&b, "Issue: %s#%d %s\n", t.WorkItem.Repository, t.WorkItem.Number, t.WorkItem.Title)
		}
	}
	if r.Context != nil {
		fmt.Fprintf(&b, "Hoy: %s · %s: %s\n", hint.EUR(r.Context.TodayEUR), r.Context.Month.Period, hint.EUR(r.Context.Month.TotalEUR))
	}
	if len(r.Segments) > 0 {
		b.WriteString(hint.Line(r.Segments) + "\n")
	}
	return b.String()
}

// statuslineInput es lo que forge statusline lee del JSON que Claude Code le
// pasa por stdin (sonda «claude statusline»): nada más se decodifica.
type statuslineInput struct {
	SessionID string `json:"session_id"`
	Cwd       string `json:"cwd"`
	Workspace struct {
		CurrentDir string `json:"current_dir"`
	} `json:"workspace"`
	Model struct {
		ID string `json:"id"`
	} `json:"model"`
	ContextWindow struct {
		Size           int      `json:"context_window_size"`
		UsedPercentage *float64 `json:"used_percentage"`
	} `json:"context_window"`
}

// maxStatuslineInput limita lo que se lee de stdin.
const maxStatuslineInput = 1 << 20

// previousTimeout es lo que se espera a la statusline anterior de la persona.
const previousTimeout = 5 * time.Second

func newStatuslineCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "statusline",
		Short: "Segmento de Forge para la statusline de Claude Code (lo instala forge setup)",
		Long: "Lee el JSON de la statusline de Claude Code por stdin, ejecuta la statusline que " +
			"tuvieras antes de Forge y añade al final la tarea, el gasto de hoy y los avisos. " +
			"Sin red: lee la caché del daemon.",
		Args: cobra.NoArgs,
		// Nunca falla: una statusline rota no debe molestar en Claude Code.
		Run: func(cmd *cobra.Command, _ []string) {
			raw, _ := io.ReadAll(io.LimitReader(cmd.InOrStdin(), maxStatuslineInput))
			// Tal cual: la statusline anterior puede llevar sus colores (ANSI).
			_, _ = io.WriteString(cmd.OutOrStdout(), statusline(cmd.Context(), raw))
		},
	}
}

// statusline compone la salida: la statusline anterior y, al final de su
// última línea, el segmento de Forge.
func statusline(ctx context.Context, raw []byte) string {
	var in statuslineInput
	_ = json.Unmarshal(raw, &in)
	h, err := home.Default()
	if err != nil {
		return ""
	}
	prev := previousStatusline(ctx, h, raw)
	dir := in.Workspace.CurrentDir
	if dir == "" {
		dir = in.Cwd
	}
	if dir == "" {
		dir, _ = os.Getwd()
	}
	// La ventana real de la sesión, para el contextLimit del recolector (D173).
	_ = claudecode.SaveWindow(h.Root(), in.SessionID, claudecode.Window{Size: in.ContextWindow.Size, Model: in.Model.ID})
	r, _ := readHint(ctx, h, dir, in.ContextWindow.UsedPercentage)
	seg := hint.Line(r.Segments)
	switch {
	case prev == "":
		return seg + "\n"
	case seg == "":
		return prev + "\n"
	default:
		return prev + "  " + seg + "\n"
	}
}

// previousStatusline ejecuta la statusline que la persona tenía antes de
// Forge con el mismo JSON y devuelve su salida sin el salto final.
func previousStatusline(ctx context.Context, h home.Home, raw []byte) string {
	command, err := claudecfg.Previous(claudecfg.PreviousPath(h.Root()))
	if err != nil || command == "" {
		return ""
	}
	ctx, cancel := context.WithTimeout(ctx, previousTimeout)
	defer cancel()
	c := shellCommand(ctx, command)
	c.Stdin = bytes.NewReader(raw)
	var out bytes.Buffer
	c.Stdout = &out
	if err := c.Run(); err != nil && out.Len() == 0 {
		return ""
	}
	return strings.TrimRight(out.String(), "\r\n")
}

// shellCommand ejecuta una orden de statusline como Claude Code: con sh y, en
// Windows, con el bash de Git si está (si no, cmd).
func shellCommand(ctx context.Context, command string) *exec.Cmd {
	if runtime.GOOS == "windows" {
		if bash, err := exec.LookPath("bash"); err == nil {
			return exec.CommandContext(ctx, bash, "-c", command)
		}
		return exec.CommandContext(ctx, "cmd", "/C", command)
	}
	return exec.CommandContext(ctx, "sh", "-c", command)
}

// errNoSession explica un 401 de un comando con red: el daemon renueva la
// sesión; si no puede, hace falta forge login.
var errNoSession = errors.New("la sesión no es válida ahora mismo: espera un momento (el daemon la renueva) o ejecuta forge login")
