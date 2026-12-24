package opencode

import (
	"context"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	cfg "github.com/hiberus-industria/forge/cli/internal/harnesscfg/opencode"
)

// Targets describe lo que Configure cambiaría (collect.Configurer).
func (c *Collector) Targets(env collect.Env) []string {
	if !c.Detect(env).Installed {
		return nil
	}
	return []string{"opencode: plugin con un aviso de la tarea y los días sin confirmar — " + cfg.PluginDir(env.Harness())}
}

// Configure instala el plugin de Forge (collect.Configurer, D33).
func (c *Collector) Configure(env collect.Env) ([]string, error) {
	if !c.Detect(env).Installed {
		return nil, nil
	}
	changed, err := cfg.ApplyPlugin(env.Harness())
	if err != nil || !changed {
		return nil, err
	}
	return []string{cfg.PluginDir(env.Harness())}, nil
}

// Diagnose comprueba los precios de LiteLLM y el plugin (collect.Diagnoser).
func (c *Collector) Diagnose(_ context.Context, env collect.Env) []harnesscfg.Finding {
	out := cfg.PriceFindings(env.Harness())
	if c.Detect(env).Installed {
		out = append(out, cfg.PluginFinding(env.Harness()))
	}
	return out
}
