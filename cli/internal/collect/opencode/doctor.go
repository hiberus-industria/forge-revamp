package opencode

import (
	"context"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	cfg "github.com/hiberus-industria/forge/cli/internal/harnesscfg/opencode"
)

// Diagnose comprueba los precios de LiteLLM y el plugin (collect.Diagnoser).
func (c *Collector) Diagnose(_ context.Context, env collect.Env) []harnesscfg.Finding {
	out := cfg.PriceFindings(env.Harness())
	if c.Detect(env).Installed {
		out = append(out, cfg.PluginFinding(env.Harness()))
	}
	return out
}
