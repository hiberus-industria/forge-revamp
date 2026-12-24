package claudecode

import (
	"os"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	cfg "github.com/hiberus-industria/forge/cli/internal/harnesscfg/claudecode"
)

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
	return []string{"Claude Code: statusline con la tarea y el gasto de hoy (envuelve la tuya si ya tienes) — " + cfg.SettingsPath(env.Harness())}
}

// Configure deja la statusline de Forge en los settings de usuario de Claude
// Code (collect.Configurer, D33).
func (c *Collector) Configure(env collect.Env) ([]string, error) {
	if !installed(env) {
		return nil, nil
	}
	changed, err := cfg.ApplyStatusline(env.Harness())
	if err != nil || !changed {
		return nil, err
	}
	return []string{cfg.SettingsPath(env.Harness())}, nil
}
