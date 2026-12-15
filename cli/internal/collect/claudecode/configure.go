package claudecode

import (
	"os"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	cfg "github.com/hiberus-industria/forge/cli/internal/harnesscfg/claudecode"
)

// ConfigDir es la carpeta de configuración de Claude Code de env:
// CLAUDE_CONFIG_DIR o ~/.claude.
func ConfigDir(env collect.Env) string { return configDir(env) }

// installed dice si Claude Code está en el equipo (su carpeta existe).
func installed(env collect.Env) bool {
	info, err := os.Stat(configDir(env))
	return err == nil && info.IsDir()
}

// Targets describe lo que Configure cambiaría (collect.Configurer).
func (c *Collector) Targets(env collect.Env) []string {
	if !installed(env) {
		return nil
	}
	return []string{"Claude Code: statusline con la tarea y el gasto de hoy (envuelve la tuya si ya tienes) — " + cfg.SettingsPath(configDir(env))}
}

// Configure deja la statusline de Forge en los settings de usuario de Claude
// Code (collect.Configurer, D33).
func (c *Collector) Configure(env collect.Env) ([]string, error) {
	if !installed(env) {
		return nil, nil
	}
	p := cfg.SettingsPath(configDir(env))
	changed, err := cfg.Apply(p, cfg.PreviousPath(env.ForgeHome))
	if err != nil || !changed {
		return nil, err
	}
	return []string{p}, nil
}

// statuslineFinding comprueba que la statusline de Forge sigue puesta.
func statuslineFinding(env collect.Env) collect.Finding {
	p := cfg.SettingsPath(configDir(env))
	ok, err := cfg.Check(p)
	f := collect.Finding{ID: "claude_code.statusline", Title: "Claude Code: statusline"}
	switch {
	case err != nil:
		f.Status, f.Code = collect.CheckWarn, "statusline_unreadable"
		f.Detail = "No se pueden leer los settings de Claude Code: " + err.Error()
		f.Fix = "Revisa " + p
	case !ok:
		f.Status, f.Code, f.Fixable = collect.CheckWarn, "statusline_missing", true
		f.Detail = "La statusline de Forge no está en " + p + ": no verás la tarea ni los avisos en Claude Code."
		f.Fix = "forge doctor --fix"
	default:
		f.Status = collect.CheckOK
		f.Detail = "Puesta en " + p + "."
	}
	return f
}
