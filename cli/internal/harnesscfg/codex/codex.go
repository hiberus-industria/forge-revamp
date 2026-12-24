// Package codex configura Codex en la tabla [otel] de su config.toml (12-telemetry.md §
// Activación).
package codex

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/tomlkeys"
)

// Tool es Codex.
type Tool struct{}

// Kind es su tool.kind.
func (Tool) Kind() string { return "codex" }

const table = "otel"

func configDir(e harnesscfg.Env) string { return e.Dir("CODEX_HOME", ".codex") }

func configPath(e harnesscfg.Env) string { return filepath.Join(configDir(e), "config.toml") }

// Detect lo da por instalado si está su carpeta.
func (Tool) Detect(e harnesscfg.Env) harnesscfg.Detection {
	if !harnesscfg.IsDir(configDir(e)) {
		return harnesscfg.Detection{}
	}
	return harnesscfg.Detection{Installed: true, Paths: []string{configPath(e)}}
}

// Inspect dice cómo está su telemetría.
func (Tool) Inspect(_ context.Context, e harnesscfg.Env) (harnesscfg.Inspection, error) {
	if err := e.Valid(); err != nil {
		return harnesscfg.Inspection{}, err
	}
	data, _, err := textfile.Read(configPath(e))
	if err != nil {
		return harnesscfg.Inspection{}, err
	}
	return config{e}.inspect(data)
}

// Apply deja la telemetría. Lo que Codex ya envíe a otro sitio no se toca.
func (Tool) Apply(_ context.Context, e harnesscfg.Env) (harnesscfg.Change, error) {
	if err := e.Valid(); err != nil {
		return harnesscfg.Change{}, err
	}
	c, taken := config{e}, false
	changed, err := textfile.Edit(configPath(e), 0o600, tomlkeys.Format, func(data, original []byte) (next, clean []byte, err error) {
		i, err := c.inspect(data)
		if err != nil {
			return nil, nil, err
		}
		taken = i.State == harnesscfg.Managed || i.State == harnesscfg.OtherDestination
		if i.State != harnesscfg.Missing {
			return data, nil, nil
		}
		// Primero, lo que la persona tuviera debajo: así, un puerto nuevo no deja nada del
		// anterior.
		if clean, err = c.undo(data, original); err != nil {
			return nil, nil, err
		}
		if next, err = tomlkeys.Set(clean, table, c.wanted()); err != nil {
			return nil, nil, c.manual(err)
		}
		return next, clean, nil
	})
	if err != nil {
		return harnesscfg.Change{}, err
	}
	if taken {
		return c.remove()
	}
	return c.change(changed), nil
}

// Remove quita la telemetría.
func (Tool) Remove(_ context.Context, e harnesscfg.Env) (harnesscfg.Change, error) {
	if err := e.Valid(); err != nil {
		return harnesscfg.Change{}, err
	}
	return config{e}.remove()
}

type config struct{ harnesscfg.Env }

func (c config) change(changed bool) harnesscfg.Change {
	if !changed {
		return harnesscfg.Change{}
	}
	return harnesscfg.Change{Files: []string{configPath(c.Env)}, Telemetry: true}
}

func (c config) remove() (harnesscfg.Change, error) {
	changed, err := textfile.Undo(configPath(c.Env), tomlkeys.Format, c.undo)
	return c.change(changed), err
}

const logsKey, tracesKey, metricsKey = "exporter", "trace_exporter", "metrics_exporter"

// wanted son las claves que pone Forge. La salida de los comandos no llega (max_bytes); los
// comandos sí, y los quita la lista blanca. Un Codex que no conozca una clave la ignora.
func (c config) wanted() []tomlkeys.KV {
	return []tomlkeys.KV{
		{Key: "log_user_prompt", Value: "false"},
		{Key: metricsKey, Value: `"none"`},
		{Key: "tool_result", Value: "{ max_bytes = 0 }"},
		{Key: logsKey, Value: `{ otlp-http = { endpoint = "` + c.URL("/v1/logs") + `", protocol = "json" } }`},
		{Key: tracesKey, Value: `{ otlp-http = { endpoint = "` + c.URL("/v1/traces") + `", protocol = "json" } }`},
	}
}

// otel es la tabla de un fichero, y target, la de Forge.
func otel(data []byte) (map[string]any, error) {
	tree, err := tomlkeys.Tree(data)
	in, _ := tree[table].(map[string]any)
	return in, err
}

func (c config) target() map[string]any {
	data, _ := tomlkeys.Set(nil, table, c.wanted())
	out, _ := otel(data)
	return out
}

// ownExporter dice si un exportador es el de Forge, con cualquiera de sus puertos.
func (c config) ownExporter(v any, path string) bool {
	kind, _ := v.(map[string]any)
	http, _ := kind["otlp-http"].(map[string]any)
	endpoint, _ := http["endpoint"].(string)
	return len(kind) == 1 && c.OwnURL(endpoint, path)
}

// own son las claves de un fichero que son de Forge. Las identifica el destino de sus
// exportadores: sin ninguno de Forge, las demás son de la persona, aunque se parezcan.
func (c config) own(data []byte) []string {
	in, err := otel(data)
	if err != nil {
		return nil
	}
	var out []string
	for key, path := range exporters {
		if path != "" && c.ownExporter(in[key], path) {
			out = append(out, key)
		}
	}
	if len(out) == 0 {
		return nil
	}
	target := c.target()
	for _, key := range []string{"log_user_prompt", metricsKey, "tool_result"} {
		if reflect.DeepEqual(in[key], target[key]) {
			out = append(out, key)
		}
	}
	slices.Sort(out)
	return out
}

// undo quita lo de Forge y deja lo que hubiera en original.
func (c config) undo(data, original []byte) ([]byte, error) {
	const what = "quita de [otel] los exportadores que van a 127.0.0.1"
	if _, err := tomlkeys.Tree(data); err != nil {
		return c.Unreadable(configPath(c.Env), data, err, what)
	}
	keys := c.own(data)
	if len(keys) == 0 {
		return data, nil
	}
	if _, err := tomlkeys.Tree(original); err != nil {
		original = nil // ilegible: lo de Forge se borra
	}
	next, err := tomlkeys.Restore(data, original, table, keys)
	if err != nil {
		return nil, &harnesscfg.ManualError{Path: configPath(c.Env), Undo: what, Err: err}
	}
	return next, nil
}

func (c config) inspect(data []byte) (harnesscfg.Inspection, error) {
	if p := c.policy(); p != "" {
		return harnesscfg.Inspection{State: harnesscfg.Managed, Where: p}, nil
	}
	in, err := otel(data)
	if err != nil {
		return harnesscfg.Inspection{}, c.manual(err)
	}
	for key, path := range exporters {
		switch v := in[key]; {
		case v == nil || v == "none" || path != "" && c.ownExporter(v, path):
		case key == metricsKey && v == "statsig": // el de fábrica: las métricas de OpenAI
		default:
			return harnesscfg.Inspection{State: harnesscfg.OtherDestination, Where: table + "." + key + " (" + configPath(c.Env) + ")"}, nil
		}
	}
	for key, want := range c.target() {
		if !reflect.DeepEqual(in[key], want) {
			return harnesscfg.Inspection{Where: configPath(c.Env)}, nil
		}
	}
	return harnesscfg.Inspection{State: harnesscfg.Applied}, nil
}

// exporters son los exportadores y la ruta del receptor a la que va cada uno.
var exporters = map[string]string{logsKey: "/v1/logs", tracesKey: "/v1/traces", metricsKey: ""}

// policy es el fichero de la empresa que apaga la telemetría o la envía a otro sitio, o "".
// Gana a config.toml. Uno que no se puede leer no se ve.
func (c config) policy() string {
	p := c.System("/etc/codex/managed_config.toml")
	if c.GOOS == "windows" {
		p = filepath.Join(configDir(c.Env), "managed_config.toml")
	}
	data, err := os.ReadFile(p)
	if err != nil {
		return ""
	}
	in, _ := otel(data)
	for _, key := range []string{logsKey, tracesKey} {
		if v := in[key]; v != nil && !c.ownExporter(v, exporters[key]) {
			return p
		}
	}
	return ""
}

// manual es el error de un fichero que no se entiende, con lo que falta en él.
func (c config) manual(err error) error {
	var b strings.Builder
	b.WriteString("[" + table + "]\n")
	for _, kv := range c.wanted() {
		b.WriteString(kv.Key + " = " + kv.Value + "\n")
	}
	p, fix := configPath(c.Env), ""
	if errors.Is(err, tomlkeys.ErrLayout) {
		fix = "Escribe [" + table + "] de " + p + " como una tabla, con su cabecera y una clave por línea,"
	}
	return &harnesscfg.ManualError{Path: p, Fix: fix, Write: b.String(), Err: err}
}
