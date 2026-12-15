package opencode

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/tailscale/hujson"

	"github.com/hiberus-industria/forge/cli/internal/collect"
)

// ConfigEnv es la configuración de opencode que fija la persona.
const ConfigEnv = "OPENCODE_CONFIG"

// litellmProvider es el proveedor de LiteLLM en la configuración de opencode
// (D101): su coste sale de los precios que esa configuración da a cada modelo.
const litellmProvider = "litellm"

// configFiles son las configuraciones globales de opencode que existen.
func configFiles(env collect.Env) []string {
	base := env.Env("XDG_CONFIG_HOME")
	if base == "" {
		base = filepath.Join(env.UserHome, ".config")
	}
	candidates := []string{
		filepath.Join(base, "opencode", "opencode.json"),
		filepath.Join(base, "opencode", "opencode.jsonc"),
	}
	if p := env.Env(ConfigEnv); p != "" {
		candidates = append(candidates, p)
	}
	var out []string
	for _, p := range candidates {
		if info, err := os.Stat(p); err == nil && info.Mode().IsRegular() && !slices.Contains(out, p) {
			out = append(out, p)
		}
	}
	return out
}

// litellmModels lee de una configuración solo los nombres de los modelos
// de LiteLLM y si tienen precio (principio 7, D101): ni options, ni apiKey,
// ni ninguna otra clave se decodifican.
func litellmModels(path string) (map[string]bool, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read opencode config: %w", err)
	}
	std, err := hujson.Standardize(raw)
	if err != nil {
		return nil, fmt.Errorf("parse opencode config %s: invalid JSONC", path)
	}
	var cfg struct {
		Provider map[string]json.RawMessage `json:"provider"`
	}
	if json.Unmarshal(std, &cfg) != nil {
		return nil, fmt.Errorf("parse opencode config %s: unexpected shape", path)
	}
	p, ok := cfg.Provider[litellmProvider]
	if !ok {
		return nil, nil
	}
	var prov struct {
		Models map[string]struct {
			Cost *struct {
				Input  *float64 `json:"input"`
				Output *float64 `json:"output"`
			} `json:"cost"`
		} `json:"models"`
	}
	if json.Unmarshal(p, &prov) != nil {
		return nil, fmt.Errorf("parse opencode config %s: unexpected litellm provider shape", path)
	}
	out := make(map[string]bool, len(prov.Models))
	for name, m := range prov.Models {
		out[name] = m.Cost != nil && m.Cost.Input != nil && m.Cost.Output != nil
	}
	return out, nil
}

// Diagnose avisa de modelos de LiteLLM sin precio en la configuración
// global de opencode: su coste llega a 0 y el servidor lo valora con el
// respaldo (D29, D101) (collect.Diagnoser).
func (c *Collector) Diagnose(_ context.Context, env collect.Env) []collect.Finding {
	out := c.priceFindings(env)
	if c.Detect(env).Installed {
		out = append(out, pluginFinding(env))
	}
	return out
}

// priceFindings avisa de modelos de LiteLLM sin precio.
func (c *Collector) priceFindings(env collect.Env) []collect.Finding {
	files := configFiles(env)
	priced := map[string]bool{}
	f := collect.Finding{ID: "opencode.litellm_prices", Title: "opencode: precios de LiteLLM"}
	for _, p := range files {
		models, err := litellmModels(p)
		if err != nil {
			f.Status, f.Code = collect.CheckWarn, "config_unreadable"
			f.Detail, f.Fix = err.Error(), "Revisa la configuración global de opencode"
			return []collect.Finding{f}
		}
		for name, ok := range models {
			priced[name] = priced[name] || ok // opencode combina los ficheros
		}
	}
	if len(priced) == 0 {
		return nil // sin LiteLLM en opencode: nada que comprobar
	}
	var missing []string
	for name, ok := range priced {
		if !ok {
			missing = append(missing, name)
		}
	}
	if len(missing) == 0 {
		f.Status, f.Detail = collect.CheckOK, fmt.Sprintf("Los %d modelos de LiteLLM tienen precio.", len(priced))
		return []collect.Finding{f}
	}
	slices.Sort(missing)
	f.Status, f.Code = collect.CheckWarn, "litellm_without_price"
	f.Detail = "Sin precio (cost) en la configuración de opencode: " + strings.Join(missing, ", ") +
		". Su uso llega con coste 0 y Forge lo estima con la tarifa de respaldo."
	f.Fix = "Instala la configuración global de opencode del equipo (con los precios de LiteLLM)"
	return []collect.Finding{f}
}
