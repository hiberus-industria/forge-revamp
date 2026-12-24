// Package claudecode configura Claude Code en su settings.json: la telemetría y los avisos
// de carpeta (12-telemetry.md § Activación y § Carpeta, repo y rama) y la statusline
// (08-cli.md § Configuración de harnesses).
package claudecode

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/jsonc"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
	"github.com/hiberus-industria/forge/cli/internal/hook"
)

// Tool es Claude Code.
type Tool struct{}

// Kind es su tool.kind.
func (Tool) Kind() string { return "claude_code" }

// configDir es su carpeta: $CLAUDE_CONFIG_DIR o ~/.claude.
func configDir(e harnesscfg.Env) string { return e.Dir("CLAUDE_CONFIG_DIR", ".claude") }

// SettingsPath son sus settings de usuario.
func SettingsPath(e harnesscfg.Env) string { return filepath.Join(configDir(e), "settings.json") }

// Detect lo da por instalado si está su carpeta.
func (Tool) Detect(e harnesscfg.Env) harnesscfg.Detection {
	if !harnesscfg.IsDir(configDir(e)) {
		return harnesscfg.Detection{}
	}
	return harnesscfg.Detection{Installed: true, Paths: []string{SettingsPath(e)}}
}

// Inspect dice cómo está su telemetría.
func (Tool) Inspect(ctx context.Context, e harnesscfg.Env) (harnesscfg.Inspection, error) {
	d, original, err := read(e)
	if err != nil {
		return harnesscfg.Inspection{}, err
	}
	t, err := newTelemetry(ctx, e)
	if err != nil {
		return harnesscfg.Inspection{}, err
	}
	return t.inspect(d, original), nil
}

// Apply deja la telemetría, los avisos de carpeta y la statusline.
func (Tool) Apply(ctx context.Context, e harnesscfg.Env) (harnesscfg.Change, error) {
	t, err := newTelemetry(ctx, e)
	if err != nil {
		return harnesscfg.Change{}, err
	}
	var restart bool
	changed, err := edit(e, func(d, original *jsonc.Doc) error {
		restart = false
		if err := setStatusline(e, d); err != nil {
			return err
		}
		switch t.inspect(d, original).State {
		case harnesscfg.Applied:
			return nil
		case harnesscfg.Missing:
			restart = !t.sending(d)
			t.undo(d, original)
			return t.set(d)
		}
		restart = t.own(d)
		t.undo(d, original)
		return nil
	})
	return change(e, changed, restart), err
}

// Remove quita lo de Forge y deja la statusline que hubiera.
func (Tool) Remove(_ context.Context, e harnesscfg.Env) (harnesscfg.Change, error) {
	if err := e.Valid(); err != nil {
		return harnesscfg.Change{}, err
	}
	t := telemetry{Env: e}
	var restart, statusline bool
	changed, err := textfile.Undo(SettingsPath(e), jsonc.Format, func(data, backup []byte) ([]byte, error) {
		restart, statusline = false, false
		d, err := jsonc.Parse(data)
		if err != nil {
			return e.Unreadable(SettingsPath(e), data, err, "quita las variables de env, los hooks y la statusline que llevan 127.0.0.1 o forge")
		}
		restart, statusline = t.own(d), hasStatusline(d)
		if err := t.undoAll(d, parseOriginal(backup)); err != nil {
			return nil, err
		}
		return d.Checked()
	})
	if err == nil && statusline {
		if rerr := os.Remove(PreviousPath(e.ForgeHome)); !errors.Is(rerr, fs.ErrNotExist) {
			err = rerr
		}
	}
	return change(e, changed, restart), err
}

func change(e harnesscfg.Env, changed, restart bool) harnesscfg.Change {
	if !changed {
		return harnesscfg.Change{}
	}
	return harnesscfg.Change{Files: []string{SettingsPath(e)}, Telemetry: restart}
}

var errComments = errors.New("Claude Code ignores a settings.json with comments or trailing commas") //nolint:staticcheck // nombre propio

// read lee los settings y su copia de seguridad.
func read(e harnesscfg.Env) (d, original *jsonc.Doc, err error) {
	if err := e.Valid(); err != nil {
		return nil, nil, err
	}
	data, backup, err := textfile.Read(SettingsPath(e))
	if err != nil {
		return nil, nil, err
	}
	if d, err = parse(e, data); err != nil {
		return nil, nil, err
	}
	return d, parseOriginal(backup), nil
}

// parse lee unos settings que Claude Code también entiende: con un comentario o una coma
// final, los ignora enteros.
func parse(e harnesscfg.Env, data []byte) (*jsonc.Doc, error) {
	d, err := jsonc.Parse(data)
	if err == nil && !d.Strict() {
		err = errComments
	}
	if err != nil {
		return nil, telemetry{Env: e}.manual(err)
	}
	return d, nil
}

// parseOriginal lee la copia de seguridad. Sin ella, o ilegible, es un fichero vacío: lo de
// Forge se borra.
func parseOriginal(data []byte) *jsonc.Doc {
	d, err := jsonc.Parse(data)
	if err != nil {
		d, _ = jsonc.Parse(nil)
	}
	return d
}

// edit cambia los settings.
func edit(e harnesscfg.Env, fn func(d, original *jsonc.Doc) error) (bool, error) {
	if err := e.Valid(); err != nil {
		return false, err
	}
	t := telemetry{Env: e}
	return textfile.Edit(SettingsPath(e), 0o600, jsonc.Format, func(data, backup []byte) (next, clean []byte, err error) {
		d, err := parse(e, data)
		if err != nil {
			return nil, nil, err
		}
		original := parseOriginal(backup)
		if clean, err = t.clean(data, original); err != nil {
			return nil, nil, err
		}
		if err := fn(d, original); err != nil {
			if errors.Is(err, jsonc.ErrShape) {
				err = t.manual(err)
			}
			return nil, nil, err
		}
		if bytes.Equal(d.Bytes(), data) || len(data) == 0 && d.Len() == 0 {
			return data, clean, nil
		}
		if !d.Strict() {
			return nil, nil, errComments
		}
		next, err = d.Checked()
		return next, clean, err
	})
}

// clean son los settings sin nada de Forge.
func (t telemetry) clean(data []byte, original *jsonc.Doc) ([]byte, error) {
	d, err := jsonc.Parse(data)
	if err != nil {
		return nil, err
	}
	if !hasStatusline(d) && !t.own(d) && len(t.ownHooks(d)) == 0 {
		return data, nil
	}
	if err := t.undoAll(d, original); err != nil {
		return nil, err
	}
	return d.Checked()
}

// telemetry es la parte de los settings que envía el uso a Forge.
type telemetry struct {
	harnesscfg.Env
	// shell es lo que la persona pone fuera de los settings, por variable. Los settings le
	// ganan.
	shell map[string][]harnesscfg.Setting
}

const (
	enableVar       = "CLAUDE_CODE_ENABLE_TELEMETRY"
	logsVar         = "OTEL_LOGS_EXPORTER"
	metricsVar      = "OTEL_METRICS_EXPORTER"
	tracesVar       = "OTEL_TRACES_EXPORTER"
	protocolVar     = "OTEL_EXPORTER_OTLP_PROTOCOL"
	logsEndpointVar = "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT"
	logsProtocolVar = "OTEL_EXPORTER_OTLP_LOGS_PROTOCOL"
)

// signalVars dicen a dónde va cada señal: ganan a harnesscfg.EndpointVar. exporterVars,
// quién la envía.
var (
	signalVars   = []string{logsEndpointVar, "OTEL_EXPORTER_OTLP_METRICS_ENDPOINT", "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT"}
	exporterVars = []string{logsVar, metricsVar, tracesVar}
)

func newTelemetry(ctx context.Context, e harnesscfg.Env) (telemetry, error) {
	t := telemetry{Env: e, shell: map[string][]harnesscfg.Setting{}}
	if err := e.Valid(); err != nil {
		return t, err
	}
	outside := e
	if e.OwnURL(e.Var(harnesscfg.EndpointVar), "") {
		// Lo ha lanzado Claude Code, que pasa a sus órdenes las variables de sus settings: el
		// entorno de este proceso repite lo de Forge.
		outside.Getenv = func(string) string { return "" }
	}
	for _, name := range slices.Concat([]string{enableVar, harnesscfg.EndpointVar, logsProtocolVar}, exporterVars, signalVars) {
		all, err := outside.Settings(ctx, name)
		if err != nil {
			return t, err
		}
		t.shell[name] = all
	}
	return t, nil
}

type variable struct{ name, value string }

// wanted son las variables que pone Forge.
func (t telemetry) wanted() []variable {
	return []variable{
		{enableVar, "1"}, {logsVar, "otlp"}, {metricsVar, "none"}, {protocolVar, "http/json"}, {harnesscfg.EndpointVar, t.URL("")},
	}
}

// override son las propias de los logs, que ganan a las de wanted: si la persona tiene
// alguna, en los settings o en su entorno, Forge pone encima la suya.
func (t telemetry) override(d *jsonc.Doc) []variable {
	return slices.DeleteFunc([]variable{{logsEndpointVar, t.URL("/v1/logs")}, {logsProtocolVar, "http/json"}}, func(v variable) bool {
		return d.Text("env", v.name) == "" && len(t.shell[v.name]) == 0
	})
}

// own dice si la telemetría de los settings es la de Forge: la identifica su destino. Con
// otro, las demás variables también son de la persona, aunque se parezcan.
func (t telemetry) own(d *jsonc.Doc) bool {
	return t.OwnURL(d.Text("env", harnesscfg.EndpointVar), "")
}

// sending dice si los settings envían ya el uso a Forge.
func (t telemetry) sending(d *jsonc.Doc) bool {
	return !slices.ContainsFunc(append(t.wanted(), t.override(d)...), func(v variable) bool { return d.Text("env", v.name) != v.value })
}

func (t telemetry) inspect(d, original *jsonc.Doc) harnesscfg.Inspection {
	if where := t.policy(); where != "" {
		return harnesscfg.Inspection{State: harnesscfg.Managed, Where: where}
	}
	if where := t.destination(d, original); where != "" {
		return harnesscfg.Inspection{State: harnesscfg.OtherDestination, Where: where}
	}
	if !t.sending(d) || !t.hooked(d) {
		return harnesscfg.Inspection{State: harnesscfg.Missing, Where: SettingsPath(t.Env)}
	}
	return harnesscfg.Inspection{State: harnesscfg.Applied}
}

// destination es dónde la persona envía ya su telemetría a otro sitio, o "". Sin
// enableVar, Claude Code no envía nada y una variable suelta no es un destino.
func (t telemetry) destination(d, original *jsonc.Doc) string {
	mine, _ := jsonc.Parse(d.Bytes()) // sin lo de Forge
	t.undo(mine, original)
	// where es el primer sitio con un valor así: los settings o, si no está ahí, el shell.
	where := func(name string, is func(string) bool) string {
		all := t.shell[name]
		if v := mine.Text("env", name); v != "" {
			all = []harnesscfg.Setting{{Value: v, Where: name + " (" + SettingsPath(t.Env) + ")"}}
		}
		if i := slices.IndexFunc(all, func(s harnesscfg.Setting) bool { return is(s.Value) }); i >= 0 {
			return all[i].Where
		}
		return ""
	}
	if where(enableVar, truthy) == "" {
		return ""
	}
	for _, name := range append([]string{harnesscfg.EndpointVar}, signalVars...) {
		if at := where(name, func(string) bool { return true }); at != "" {
			return at
		}
	}
	for _, name := range exporterVars {
		if at := where(name, func(v string) bool { return v != "none" }); at != "" {
			return at
		}
	}
	return ""
}

func truthy(v string) bool {
	return slices.Contains([]string{"1", "true", "yes", "on"}, strings.ToLower(strings.TrimSpace(v)))
}

// policy es el fichero de la empresa que apaga la telemetría o la envía a otro sitio, o "".
// Gana a los settings de la persona. Uno que no se puede leer no se ve.
func (t telemetry) policy() string {
	dir := map[string]string{"darwin": "/Library/Application Support/ClaudeCode", "windows": `C:\Program Files\ClaudeCode`}[t.GOOS]
	if dir == "" {
		dir = "/etc/claude-code"
	}
	dir = t.System(dir)
	more, _ := filepath.Glob(filepath.Join(dir, "managed-settings.d", "*.json"))
	for _, p := range append([]string{filepath.Join(dir, "managed-settings.json")}, more...) {
		data, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		d, err := jsonc.Parse(data)
		if err != nil {
			continue
		}
		for _, v := range append(t.wanted(), variable{logsEndpointVar, t.URL("/v1/logs")}, variable{logsProtocolVar, "http/json"}) {
			got := d.Text("env", v.name)
			if got == "" || got == v.value || v.name == metricsVar || v.name == enableVar && truthy(got) {
				continue
			}
			return p
		}
	}
	return ""
}

// set pone las variables y los avisos de carpeta.
func (t telemetry) set(d *jsonc.Doc) error {
	for _, v := range append(t.wanted(), t.override(d)...) {
		if err := d.Set(v.value, "env", v.name); err != nil {
			return err
		}
	}
	hooks := hook.ClaudeCode(t.ForgeCommand())
	for _, event := range slices.Sorted(maps.Keys(hooks)) {
		for _, group := range hooks[event].([]any) {
			if err := d.Set(group, "hooks", event, d.Len("hooks", event)); err != nil {
				return err
			}
		}
	}
	return nil
}

// needed son las variables de Forge que hacen falta para lo que la persona ha enviado a otro
// sitio con la telemetría de Forge en marcha: un exportador suyo o un destino para los logs.
// Al quitar lo de Forge se quedan, porque sin ellas dejaría de salir. Un exportador que ya
// estaba en original no cuenta: con la telemetría apagada no enviaba nada.
func (t telemetry) needed(d, original *jsonc.Doc) []string {
	if !truthy(d.Text("env", enableVar)) {
		return nil
	}
	if v := d.Text("env", logsEndpointVar); v != "" && !t.OwnURL(v, "/v1/logs") {
		return []string{enableVar, logsVar, protocolVar, logsProtocolVar}
	}
	var out []string
	for _, name := range exporterVars {
		v := d.Text("env", name)
		if v == "" || v == "none" || v == "otlp" && name == logsVar || v == original.Text("env", name) {
			continue
		}
		out = append(out, enableVar)
		if strings.Contains(v, "otlp") {
			out = append(out, protocolVar)
		}
	}
	return out
}

// undoAll deja los settings como estaban sin Forge.
func (t telemetry) undoAll(d, original *jsonc.Doc) error {
	t.undo(d, original)
	return undoStatusline(t.Env, d, original)
}

// undo quita las variables y los avisos de Forge, y deja lo que hubiera en original.
func (t telemetry) undo(d, original *jsonc.Doc) {
	if t.own(d) {
		needed := t.needed(d, original)
		for _, v := range append(t.wanted(), variable{logsEndpointVar, ""}, variable{logsProtocolVar, "http/json"}) {
			got := d.Text("env", v.name)
			own := got == v.value
			switch v.name {
			case harnesscfg.EndpointVar:
				own = true
			case logsEndpointVar:
				own = t.OwnURL(got, "/v1/logs")
			}
			if own && !slices.Contains(needed, v.name) {
				d.Restore(original, "env", v.name)
			}
		}
	}
	for _, h := range t.ownHooks(d) {
		d.Delete("hooks", h.event, h.group, "hooks", h.at)
		if d.Len("hooks", h.event, h.group, "hooks") == 0 {
			d.Delete("hooks", h.event, h.group)
			d.Prune(original, "hooks", h.event)
		}
	}
}

// place es dónde está un aviso dentro de los settings.
type place struct {
	event     string
	group, at int
}

// ownHooks son los avisos de Forge, de atrás adelante: así se pueden ir quitando.
func (t telemetry) ownHooks(d *jsonc.Doc) []place {
	v, _ := d.Get("hooks")
	events, _ := v.(map[string]any)
	var out []place
	for _, event := range slices.Sorted(maps.Keys(events)) {
		for g := d.Len("hooks", event) - 1; g >= 0; g-- {
			for i := d.Len("hooks", event, g, "hooks") - 1; i >= 0; i-- {
				var h struct {
					Command string   `json:"command"`
					Args    []string `json:"args"`
				}
				v, _ := d.Get("hooks", event, g, "hooks", i)
				raw, _ := json.Marshal(v)
				if json.Unmarshal(raw, &h) == nil && harnesscfg.OwnCommand(h.Command, h.Args, "hook") {
					out = append(out, place{event, g, i})
				}
			}
		}
	}
	return out
}

// hooked dice si están los avisos de carpeta, y solo esos.
func (t telemetry) hooked(d *jsonc.Doc) bool {
	want := hook.ClaudeCode(t.ForgeCommand())
	own := t.ownHooks(d)
	for _, h := range own {
		group, _ := d.Get("hooks", h.event, h.group)
		raw, _ := json.Marshal(want[h.event])
		var groups []any
		if json.Unmarshal(raw, &groups) != nil || !slices.ContainsFunc(groups, func(g any) bool { return reflect.DeepEqual(g, group) }) {
			return false
		}
	}
	return len(own) == len(want)
}

// manual es el error de unos settings que no se pueden cambiar, con lo que falta en ellos.
func (t telemetry) manual(err error) error {
	d, _ := jsonc.Parse(nil)
	if serr := t.set(d); serr != nil {
		return serr
	}
	p, fix := SettingsPath(t.Env), ""
	switch {
	case errors.Is(err, errComments):
		fix = "Quita los comentarios y las comas finales de " + p + " (con ellos, Claude Code lo ignora entero)"
	case errors.Is(err, jsonc.ErrShape):
		fix = "Corrige " + p + ", que tiene que ser un objeto JSON, igual que sus «env» y «hooks»,"
	}
	return &harnesscfg.ManualError{Path: p, Fix: fix, Write: string(d.Bytes()), Err: err}
}
