package opencode

import (
	"path/filepath"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	cfg "github.com/hiberus-industria/forge/cli/internal/harnesscfg/opencode"
)

// PluginDir es la carpeta del plugin de Forge en la configuración global de
// opencode de env.
func PluginDir(env collect.Env) string {
	base := env.Env("XDG_CONFIG_HOME")
	if base == "" {
		base = filepath.Join(env.UserHome, ".config")
	}
	return cfg.PluginDir(base)
}

// forgeExe es el binario que lanza el plugin (forge del PATH si no se sabe).
func forgeExe(env collect.Env) string {
	if env.ForgeExe != "" {
		return env.ForgeExe
	}
	return "forge"
}

// Targets describe lo que Configure cambiaría (collect.Configurer).
func (c *Collector) Targets(env collect.Env) []string {
	if !c.Detect(env).Installed {
		return nil
	}
	return []string{"opencode: plugin con un aviso de la tarea y los días sin confirmar — " + PluginDir(env)}
}

// Configure instala el plugin de Forge (collect.Configurer, D33).
func (c *Collector) Configure(env collect.Env) ([]string, error) {
	if !c.Detect(env).Installed {
		return nil, nil
	}
	dir := PluginDir(env)
	changed, err := cfg.Apply(dir, forgeExe(env))
	if err != nil || !changed {
		return nil, err
	}
	return []string{dir}, nil
}

// pluginFinding comprueba que el plugin está instalado y al día.
func pluginFinding(env collect.Env) collect.Finding {
	f := collect.Finding{ID: "opencode.plugin", Title: "opencode: plugin de Forge"}
	dir := PluginDir(env)
	if cfg.Check(dir, forgeExe(env)) {
		f.Status, f.Detail = collect.CheckOK, "Instalado en "+dir+"."
		return f
	}
	f.Status, f.Code, f.Fixable = collect.CheckWarn, "plugin_missing", true
	f.Detail = "El plugin de Forge no está (o no está al día) en " + dir + ": no verás avisos en opencode."
	f.Fix = "forge doctor --fix"
	return f
}
