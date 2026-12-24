// Package vscode configura la telemetría de los agentes de VS Code en sus ajustes
// (12-telemetry.md § Activación): chat.agentHost.otel.* para los agentes Copilot, Codex y
// Claude, y github.copilot.chat.otel.* para el agente Local. Con Remote-WSL, además, los
// de máquina de la distro, que el agente Local no lee.
package vscode

import (
	"bytes"
	"context"
	"errors"
	"path/filepath"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/copilot"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/jsonc"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// Tool es VS Code.
type Tool struct{}

// Kind es su tool.kind.
func (Tool) Kind() string { return "copilot_vscode" }

// group son los ajustes de unos agentes: las claves que empiezan por él.
type group string

const (
	agentHost  group = "chat.agentHost.otel."
	localAgent group = "github.copilot.chat.otel."
)

// target es un fichero de ajustes y los grupos que lleva.
type target struct {
	path   string
	groups []group
}

// targets son los ficheros de ajustes de este equipo.
func targets(e harnesscfg.Env) []target {
	var out []target
	if p := SettingsPath(e.GOOS, e.UserHome, e.Getenv); harnesscfg.IsDir(filepath.Dir(p)) {
		out = append(out, target{p, []group{agentHost, localAgent}})
	}
	if server := filepath.Join(e.UserHome, ".vscode-server"); e.WSL && harnesscfg.IsDir(server) {
		out = append(out, target{filepath.Join(server, "data", "Machine", "settings.json"), []group{agentHost}})
	}
	return out
}

// Detect lo da por instalado si están sus ajustes de usuario o, en WSL, su servidor.
func (Tool) Detect(e harnesscfg.Env) harnesscfg.Detection {
	var d harnesscfg.Detection
	for _, t := range targets(e) {
		d.Installed, d.Paths = true, append(d.Paths, t.path)
	}
	if d.Installed {
		d.Paths = append(d.Paths, copilot.HookFile(e))
	}
	return d
}

// Inspect dice cómo está su telemetría. Manda el grupo de los agentes Copilot, Codex y
// Claude: el agente Local puede ir a otro sitio él solo, y se dice en Where.
func (Tool) Inspect(ctx context.Context, e harnesscfg.Env) (harnesscfg.Inspection, error) {
	c, err := newConfig(ctx, e)
	if err != nil {
		return harnesscfg.Inspection{}, err
	}
	return c.inspect()
}

func (c config) inspect() (harnesscfg.Inspection, error) {
	if c.policy != "" {
		return harnesscfg.Inspection{State: harnesscfg.Managed, Where: c.policy}, nil
	}
	out := harnesscfg.Inspection{State: harnesscfg.Applied}
	all := targets(c.Env)
	if len(all) == 0 {
		return harnesscfg.Inspection{}, nil
	}
	for _, t := range all {
		data, backup, err := textfile.Read(t.path)
		if err != nil {
			return harnesscfg.Inspection{}, err
		}
		d, err := c.parse(t, data)
		if err != nil {
			return harnesscfg.Inspection{}, err
		}
		for _, g := range t.groups {
			where := c.destination(t, g, d, parseOriginal(backup))
			switch {
			case where != "" && g == localAgent:
				if out.State == harnesscfg.Applied {
					out.Where = where
				}
			case where != "":
				return harnesscfg.Inspection{State: harnesscfg.OtherDestination, Where: where}, nil
			case !c.applied(g, d):
				out = harnesscfg.Inspection{Where: t.path} // sigue: puede haber otro destino después
			}
		}
	}
	if hooks, err := copilot.HooksApplied(c.Env); err != nil || !hooks {
		return harnesscfg.Inspection{Where: copilot.HookFile(c.Env)}, err
	}
	return out, nil
}

// Apply deja la telemetría y los avisos de carpeta, y quita lo que ponían versiones
// anteriores.
func (Tool) Apply(ctx context.Context, e harnesscfg.Env) (harnesscfg.Change, error) {
	c, err := newConfig(ctx, e)
	if err != nil {
		return harnesscfg.Change{}, err
	}
	i, err := c.inspect()
	switch {
	case err != nil:
		return harnesscfg.Change{}, err
	case i.State == harnesscfg.Managed || i.State == harnesscfg.OtherDestination:
		return c.rewrite(c.remove) // los avisos se quedan: pueden ser los de Copilot CLI
	}
	out, err := c.rewrite(c.apply)
	if err != nil {
		return out, err
	}
	hooks, err := copilot.ApplyHooks(e)
	out.Add(hooks)
	return out, err
}

// Remove quita la telemetría y los avisos.
func (Tool) Remove(_ context.Context, e harnesscfg.Env) (harnesscfg.Change, error) {
	if err := e.Valid(); err != nil {
		return harnesscfg.Change{}, err
	}
	c := config{Env: e}
	out, err := c.rewrite(c.remove)
	hooks, herr := copilot.RemoveHooks(e)
	out.Add(hooks)
	return out, errors.Join(err, herr)
}

// rewrite cambia los ficheros de ajustes, y quita el de una versión anterior. Sigue aunque
// uno falle.
func (c config) rewrite(change func(target) (bool, error)) (harnesscfg.Change, error) {
	out, err := removeServerEnv(c.Env)
	errs := []error{err}
	for _, t := range targets(c.Env) {
		changed, err := change(t)
		errs = append(errs, err)
		if changed {
			out.Add(harnesscfg.Change{Files: []string{t.path}, Telemetry: true})
		}
	}
	return out, errors.Join(errs...)
}

// config es lo que hay fuera de los ajustes y les gana.
type config struct {
	harnesscfg.Env
	// policy es el fichero de la empresa, o "".
	policy string
	// elsewhere es la variable con la que la persona envía cada grupo a otro sitio.
	elsewhere map[group]string
}

func newConfig(ctx context.Context, e harnesscfg.Env) (config, error) {
	c := config{Env: e}
	if err := e.Valid(); err != nil {
		return c, err
	}
	c.policy = copilot.Policy(e)
	every, err := e.ForeignEndpoint(ctx)
	if err != nil {
		return c, err
	}
	local := every
	for _, v := range []struct {
		name string
		own  func(string) bool
	}{
		{harnesscfg.CopilotEndpointVar, func(string) bool { return false }},
		{harnesscfg.CopilotFileVar, e.OwnFile},
	} {
		if local != "" {
			break
		}
		if local, err = e.Foreign(ctx, v.name, v.own); err != nil {
			return c, err
		}
	}
	c.elsewhere = map[group]string{agentHost: every, localAgent: local}
	return c, nil
}

func (c config) key(g group, name string) string { return string(g) + name }

func (c config) text(d *jsonc.Doc, g group, name string) string { return d.Text(c.key(g, name)) }

// ownURL y ownFile dicen si un grupo es de Forge: lo identifica su destino. El fichero es
// el que ponían versiones anteriores.
func (c config) ownURL(g group, d *jsonc.Doc) bool { return c.OwnURL(c.text(d, g, "otlpEndpoint"), "") }

func (c config) ownFile(g group, d *jsonc.Doc) bool { return c.OwnFile(c.text(d, g, "outfile")) }

func (c config) own(d *jsonc.Doc) bool {
	return c.ownURL(agentHost, d) || c.ownURL(localAgent, d) || c.ownFile(localAgent, d)
}

func (c config) applied(g group, d *jsonc.Doc) bool {
	enabled, _ := d.Get(c.key(g, "enabled"))
	return enabled == true && c.text(d, g, "exporterType") == "otlp-http" && c.text(d, g, "otlpEndpoint") == c.URL("") && !c.ownFile(g, d)
}

func (c config) set(g group, d *jsonc.Doc) error {
	return errors.Join(
		d.Set(true, c.key(g, "enabled")),
		d.Set("otlp-http", c.key(g, "exporterType")),
		d.Set(c.URL(""), c.key(g, "otlpEndpoint")),
	)
}

// undo quita lo de Forge de un grupo y deja lo que hubiera en original.
func (c config) undo(g group, d, original *jsonc.Doc) {
	byURL, byFile := c.ownURL(g, d), c.ownFile(g, d)
	if !byURL && !byFile {
		return
	}
	restore := func(name string, own bool) {
		if own {
			d.Restore(original, c.key(g, name))
		}
	}
	is := func(name string, value any) bool {
		v, ok := d.Get(c.key(g, name))
		return ok && v == value
	}
	// Con un fichero de la persona, puesto después, lo que lo enciende ya es suyo.
	elsewhere := c.text(d, g, "outfile") != "" && !byFile
	restore("enabled", is("enabled", true) && !elsewhere)
	restore("exporterType", byURL && is("exporterType", "otlp-http") || byFile && is("exporterType", "file"))
	restore("captureContent", byFile && is("captureContent", false))
	restore("otlpEndpoint", byURL)
	restore("outfile", byFile)
}

// destination es dónde la persona envía ya un grupo a otro sitio, o "".
func (c config) destination(t target, g group, d, original *jsonc.Doc) string {
	if where := c.elsewhere[g]; where != "" {
		return where
	}
	mine, _ := jsonc.Parse(d.Bytes()) // sin lo de Forge
	c.undo(g, mine, original)
	for _, name := range []string{"otlpEndpoint", "outfile"} {
		if c.text(mine, g, name) != "" {
			return c.key(g, name) + " (" + t.path + ")"
		}
	}
	// Encendida sin decir adónde, envía al puerto por defecto de este equipo.
	if enabled, _ := mine.Get(c.key(g, "enabled")); enabled == true {
		return c.key(g, "enabled") + " (" + t.path + ")"
	}
	return ""
}

func (c config) parse(t target, data []byte) (*jsonc.Doc, error) {
	d, err := jsonc.Parse(data)
	if err != nil {
		return nil, c.manual(t, err)
	}
	d.Indent("    ") // el de VS Code
	return d, nil
}

func parseOriginal(data []byte) *jsonc.Doc {
	d, err := jsonc.Parse(data)
	if err != nil {
		d, _ = jsonc.Parse(nil)
	}
	return d
}

// apply deja los grupos de un fichero, menos el del agente Local si va a otro sitio.
func (c config) apply(t target) (bool, error) {
	return textfile.Edit(t.path, 0o600, jsonc.Format, func(data, backup []byte) (next, clean []byte, err error) {
		d, err := c.parse(t, data)
		if err != nil {
			return nil, nil, err
		}
		original := parseOriginal(backup)
		if clean, err = c.clean(t, data, original); err != nil {
			return nil, nil, err
		}
		for _, g := range t.groups {
			if c.applied(g, d) && c.elsewhere[g] == "" {
				continue
			}
			taken := c.destination(t, g, d, original) != ""
			c.undo(g, d, original)
			if taken {
				continue
			}
			if err := c.set(g, d); err != nil {
				return nil, nil, err
			}
		}
		if bytes.Equal(d.Bytes(), data) {
			return data, clean, nil
		}
		next, err = d.Checked()
		return next, clean, err
	})
}

// clean son los ajustes sin nada de Forge.
func (c config) clean(t target, data []byte, original *jsonc.Doc) ([]byte, error) {
	d, err := jsonc.Parse(data)
	if err != nil {
		return nil, err
	}
	if !c.own(d) {
		return data, nil
	}
	for _, g := range t.groups {
		c.undo(g, d, original)
	}
	return d.Checked()
}

func (c config) remove(t target) (bool, error) {
	return textfile.Undo(t.path, jsonc.Format, func(data, backup []byte) ([]byte, error) {
		next, err := c.clean(t, data, parseOriginal(backup))
		if err != nil {
			return c.Unreadable(t.path, data, err, "quita los ajustes de "+string(agentHost)+"* y "+string(localAgent)+"* que llevan 127.0.0.1 o forge/telemetry")
		}
		return next, nil
	})
}

func (c config) manual(t target, err error) error {
	d, _ := jsonc.Parse(nil)
	d.Indent("    ")
	for _, g := range t.groups {
		if serr := c.set(g, d); serr != nil {
			return serr
		}
	}
	return &harnesscfg.ManualError{Path: t.path, Write: string(d.Bytes()), Err: err}
}

// removeServerEnv quita el bloque que ponían versiones anteriores en el entorno del
// servidor de VS Code de una distro: sus variables ganarían a los ajustes.
func removeServerEnv(e harnesscfg.Env) (harnesscfg.Change, error) {
	p := filepath.Join(e.UserHome, ".vscode-server", "server-env-setup")
	changed, err := textfile.Undo(p, textfile.Shell, func(data, _ []byte) ([]byte, error) {
		next, err := textfile.ShellMarkers.WithoutBlock(data)
		if err != nil {
			err = &harnesscfg.ManualError{Path: p, Undo: "quita el bloque «" + textfile.ShellMarkers.Start + "»", Err: err}
		}
		return next, err
	})
	if !changed {
		return harnesscfg.Change{}, err
	}
	return harnesscfg.Change{Files: []string{p}, Telemetry: true}, err
}
