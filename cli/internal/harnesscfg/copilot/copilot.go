// Package copilot configura Copilot CLI: la variable de entorno con el fichero donde deja
// su telemetría (12-telemetry.md § Activación) y los avisos de carpeta, que comparte con el
// agente Copilot de VS Code.
package copilot

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/jsonc"
)

// Tool es Copilot CLI.
type Tool struct{}

// Kind es su tool.kind.
func (Tool) Kind() string { return "copilot_cli" }

// Detect lo da por instalado si está su binario. Su carpeta no basta: también la crean
// VS Code y los avisos de Forge.
func (Tool) Detect(e harnesscfg.Env) harnesscfg.Detection {
	if !hasProgram(e) {
		return harnesscfg.Detection{}
	}
	return harnesscfg.Detection{Installed: true, Paths: append(variablePlaces(e), HookFile(e))}
}

// hasProgram busca el binario en el PATH y donde lo dejan sus instaladores: el daemon
// puede arrancar con un PATH mínimo.
func hasProgram(e harnesscfg.Env) bool {
	dirs, names := filepath.SplitList(e.Var("PATH")), []string{"copilot"}
	dirs = append(dirs, filepath.Join(e.UserHome, ".local", "bin"), filepath.Join(e.UserHome, ".npm-global", "bin"))
	if e.GOOS == "windows" {
		names = []string{"copilot.exe", "copilot.cmd"}
		dirs = append(dirs, filepath.Join(e.UserHome, "AppData", "Roaming", "npm"))
	} else {
		dirs = append(dirs, e.System("/opt/homebrew/bin"), e.System("/usr/local/bin"))
	}
	return slices.ContainsFunc(dirs, func(dir string) bool {
		return slices.ContainsFunc(names, func(name string) bool {
			info, err := os.Stat(filepath.Join(dir, name))
			return err == nil && info.Mode().IsRegular() && filepath.IsAbs(dir)
		})
	})
}

// file es el fichero donde Copilot CLI deja su telemetría.
func file(e harnesscfg.Env) string {
	return filepath.Join(e.ForgeHome, "telemetry", harnesscfg.CopilotCLIFile)
}

// Inspect dice cómo está su telemetría.
func (Tool) Inspect(ctx context.Context, e harnesscfg.Env) (harnesscfg.Inspection, error) {
	if i, err := taken(ctx, e); err != nil || i.State != harnesscfg.Missing {
		return i, err
	}
	where, err := missingVariable(ctx, e)
	if err != nil || where != "" {
		return harnesscfg.Inspection{Where: where}, err
	}
	ok, err := HooksApplied(e)
	if err != nil || !ok {
		return harnesscfg.Inspection{Where: HookFile(e)}, err
	}
	return harnesscfg.Inspection{State: harnesscfg.Applied}, nil
}

// Apply pone la variable y los avisos de carpeta. Con otro destino quita la variable; los
// avisos se quedan, porque pueden ser los de VS Code.
func (Tool) Apply(ctx context.Context, e harnesscfg.Env) (harnesscfg.Change, error) {
	i, err := taken(ctx, e)
	if err != nil {
		return harnesscfg.Change{}, err
	}
	if i.State != harnesscfg.Missing {
		return unsetVariable(ctx, e)
	}
	c, err := setVariable(ctx, e)
	if err != nil {
		return c, err
	}
	hooks, err := ApplyHooks(e)
	c.Add(hooks)
	return c, err
}

// Remove quita la variable y los avisos.
func (Tool) Remove(ctx context.Context, e harnesscfg.Env) (harnesscfg.Change, error) {
	if err := e.Valid(); err != nil {
		return harnesscfg.Change{}, err
	}
	c, verr := unsetVariable(ctx, e)
	hooks, herr := RemoveHooks(e)
	c.Add(hooks)
	if verr != nil {
		return c, verr
	}
	return c, herr
}

// taken dice si la telemetría va ya a otro sitio, por la empresa o por la persona. Missing
// es que no.
func taken(ctx context.Context, e harnesscfg.Env) (harnesscfg.Inspection, error) {
	if err := e.Valid(); err != nil {
		return harnesscfg.Inspection{}, err
	}
	if p := Policy(e); p != "" {
		return harnesscfg.Inspection{State: harnesscfg.Managed, Where: p}, nil
	}
	where, err := destination(ctx, e)
	if err != nil || where == "" {
		return harnesscfg.Inspection{}, err
	}
	return harnesscfg.Inspection{State: harnesscfg.OtherDestination, Where: where}, nil
}

// destination es la variable con la que la persona envía ya su telemetría a otro sitio. La
// de Forge cambiaría su exportador: con las dos, Copilot CLI solo escribe en el fichero.
func destination(ctx context.Context, e harnesscfg.Env) (string, error) {
	files, err := e.Settings(ctx, harnesscfg.CopilotFileVar)
	if err != nil {
		return "", err
	}
	for _, f := range files {
		if !e.OwnFile(f.Value) {
			return f.Where, nil
		}
	}
	where, err := e.Foreign(ctx, harnesscfg.CopilotTypeVar, func(v string) bool { return v == "file" })
	if err != nil || where != "" {
		return where, err
	}
	if where, err = e.ForeignEndpoint(ctx); err != nil || where != "" || len(files) > 0 {
		return where, err
	}
	// Encendida sin decir adónde, envía al puerto por defecto de este equipo.
	return e.Foreign(ctx, enabledVar, func(v string) bool { return !strings.EqualFold(v, "true") })
}

const enabledVar = "COPILOT_OTEL_ENABLED"

// Policy es el fichero de la empresa que apaga la telemetría de Copilot o la envía a otro
// sitio, o "". Vale para Copilot CLI y para VS Code. Uno que no se puede leer no se ve.
func Policy(e harnesscfg.Env) string {
	dir := map[string]string{"darwin": "/Library/Application Support/GitHubCopilot", "windows": `C:\Program Files\GitHubCopilot`}[e.GOOS]
	if dir == "" {
		dir = "/etc/github-copilot"
	}
	p := filepath.Join(e.System(dir), "managed-settings.json")
	data, err := os.ReadFile(p)
	if err != nil {
		return ""
	}
	d, err := jsonc.Parse(data)
	if err != nil {
		return ""
	}
	enabled, set := d.Get("telemetry", "enabled")
	if set && enabled == false || d.Text("telemetry", "endpoint") != "" || d.Text("telemetry", "filePath") != "" {
		return p
	}
	return ""
}
