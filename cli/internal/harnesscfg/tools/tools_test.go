package tools

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"maps"
	"math/rand/v2"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/cfgtest"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/claudecode"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/jsonc"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/opencode"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/vscode"
)

const (
	claudeFile  = ".claude/settings.json"
	codexFile   = ".codex/config.toml"
	codeFile    = ".config/Code/User/settings.json"
	machineFile = ".vscode-server/data/Machine/settings.json"
	serverEnv   = ".vscode-server/server-env-setup"
	serviceFile = ".config/opencode/service.json"
	profile     = ".profile"
	fishFile    = ".config/fish/conf.d/forge.fish"
	foreign     = "https://otel.secret.example"
)

// machine es el equipo de una persona, en una carpeta temporal, con todas las herramientas.
type machine struct {
	t     *testing.T
	home  string
	env   harnesscfg.Env
	vars  map[string]string
	tools map[string]harnesscfg.Tool
	// opencode: si está respondiendo, y las veces que Forge le ha parado el servicio.
	busy  bool
	stops int
}

func newMachine(t *testing.T, files map[string]string) *machine {
	t.Helper()
	// La carpeta pasa por un enlace simbólico, como /var en macOS: lo que se enseña a la persona
	// lleva su ruta, no la resuelta.
	root := filepath.Join(t.TempDir(), "link")
	target := t.TempDir()
	if err := os.Symlink(target, root); err != nil { // en Windows hacen falta permisos
		root = target
	}
	m := &machine{t: t, home: filepath.Join(root, "home"), vars: map[string]string{}, tools: map[string]harnesscfg.Tool{}}
	m.env = harnesscfg.Env{
		UserHome: m.home, ForgeHome: filepath.Join(m.home, "forge"), ForgeExe: filepath.Join(m.home, "my bin", "forge"),
		GOOS: "linux", WSL: true, Port: 47318, Getenv: func(k string) string { return m.vars[k] }, Root: filepath.Join(root, "system"),
	}
	for _, d := range []string{".claude", ".codex", ".config/Code/User", ".config/opencode", ".vscode-server"} {
		m.must(os.MkdirAll(m.path(d), 0o755))
	}
	m.write(".local/bin/copilot", "")
	for name, s := range files {
		m.write(name, s)
	}
	for _, tool := range All(m.opencode) {
		m.tools[tool.Kind()] = tool
	}
	return m
}

func (m *machine) must(err error) {
	m.t.Helper()
	if err != nil {
		m.t.Fatal(err)
	}
}

func (m *machine) path(name string) string { return filepath.Join(m.home, filepath.FromSlash(name)) }

func (m *machine) write(name, s string) {
	m.t.Helper()
	m.must(os.MkdirAll(filepath.Dir(m.path(name)), 0o755))
	m.must(os.WriteFile(m.path(name), []byte(s), 0o600))
}

func (m *machine) read(name string) string {
	m.t.Helper()
	b, err := os.ReadFile(m.path(name))
	m.must(err)
	return string(b)
}

// opencode hace lo que el de verdad con su servicio: la variable va en service.json, y
// cambiarla lo para.
func (m *machine) opencode(_ context.Context, _ []string, args ...string) ([]byte, error) {
	conf, env := map[string]any{}, map[string]any{}
	if raw, err := os.ReadFile(m.path(serviceFile)); err == nil {
		m.must(json.Unmarshal(raw, &conf))
	}
	if v, ok := conf["env"].(map[string]any); ok {
		env = v
	}
	switch cmd := strings.Join(args[:min(3, len(args))], " "); cmd {
	case "service get env":
		v, _ := env[args[3]].(string)
		return []byte(v + "\n"), nil
	case "service set env":
		env[args[3]] = args[4]
	case "service unset env":
		delete(env, args[3])
	case "service status":
		return []byte("http://127.0.0.1:4096\n"), nil
	case "service get password":
		return []byte("x\n"), nil
	case "api session.active --server":
		if m.busy {
			return []byte(`{"data":{"ses_1":{}}}`), nil
		}
		return []byte(`{"data":{}}`), nil
	default:
		return nil, errors.New("unexpected " + cmd)
	}
	m.stops++
	if conf["env"] = env; len(env) == 0 {
		delete(conf, "env")
	}
	raw, err := json.MarshalIndent(conf, "", "  ")
	m.must(err)
	m.write(serviceFile, string(append(raw, '\n')))
	return nil, nil
}

// snapshot son los ficheros de la persona, con sus permisos y su fecha. No, los de
// ~/forge ni las copias de seguridad, que se quedan.
func (m *machine) snapshot() map[string]string {
	m.t.Helper()
	out := map[string]string{}
	m.must(filepath.WalkDir(m.home, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || strings.HasSuffix(p, textfile.BackupSuffix) || strings.HasPrefix(p, m.env.ForgeHome) {
			return err
		}
		raw, err := os.ReadFile(p)
		info, serr := d.Info()
		rel, _ := filepath.Rel(m.home, p)
		out[filepath.ToSlash(rel)] = info.Mode().String() + "\n" + string(raw)
		return errors.Join(err, serr)
	}))
	return out
}

func (m *machine) same(want map[string]string, what string) {
	m.t.Helper()
	got := m.snapshot()
	for _, name := range slices.Sorted(maps.Keys(got)) {
		if w, ok := want[name]; !ok || w != got[name] {
			m.t.Fatalf("%s: %s\n got %q\nwant %q", what, name, got[name], w)
		}
	}
	for name := range want {
		if _, ok := got[name]; !ok {
			m.t.Fatalf("%s: %s is gone", what, name)
		}
	}
}

// apply configura todas. Que un fichero no se entienda vale: los demás siguen.
func (m *machine) apply() (c harnesscfg.Change, manual []*harnesscfg.ManualError) {
	m.t.Helper()
	for _, kind := range slices.Sorted(maps.Keys(m.tools)) {
		change, err := m.tools[kind].Apply(context.Background(), m.env)
		c.Add(change)
		if e, ok := errors.AsType[*harnesscfg.ManualError](err); ok {
			manual = append(manual, e)
		} else {
			m.must(err)
		}
	}
	return c, manual
}

// previousVersion deja lo que ponía Forge antes de la telemetría por el puerto.
func (m *machine) previousVersion() error {
	_, serr := vscode.ApplySettings(m.path(codeFile), vscode.OutFile("linux", m.env.ForgeHome))
	_, cerr := claudecode.ApplyStatusline(m.env)
	return errors.Join(serr, cerr)
}

func (m *machine) remove() {
	m.t.Helper()
	for _, kind := range slices.Sorted(maps.Keys(m.tools)) {
		if _, err := m.tools[kind].Remove(context.Background(), m.env); err != nil {
			if _, ok := errors.AsType[*harnesscfg.ManualError](err); !ok {
				m.t.Fatalf("%s: %v", kind, err)
			}
		}
	}
}

func (m *machine) state(kind string) harnesscfg.Inspection {
	m.t.Helper()
	i, err := m.tools[kind].Inspect(context.Background(), m.env)
	if err != nil {
		m.t.Fatalf("%s: %v", kind, err)
	}
	if strings.Contains(i.Where, "secret") {
		m.t.Fatalf("%s: the value of a setting is shown: %s", kind, i.Where)
	}
	return i
}

// install es apply en un equipo donde todo se entiende.
func (m *machine) install() harnesscfg.Change {
	m.t.Helper()
	c, manual := m.apply()
	if len(manual) > 0 {
		m.t.Fatal(manual[0])
	}
	return c
}

func TestEveryToolIsConfigured(t *testing.T) {
	m := newMachine(t, nil)
	for kind := range m.tools {
		if !m.tools[kind].Detect(m.env).Installed || m.state(kind).State != harnesscfg.Missing {
			t.Errorf("%s: %+v", kind, m.state(kind))
		}
	}
	if c := m.install(); !c.Telemetry || c.Deferred {
		t.Fatalf("change = %+v", c)
	}
	for kind := range m.tools {
		if s := m.state(kind); s.State != harnesscfg.Applied {
			t.Errorf("%s: %+v", kind, s)
		}
	}
	before, stops := m.snapshot(), m.stops
	if c := m.install(); len(c.Files) > 0 || c.Telemetry || m.stops != stops {
		t.Errorf("second time: %+v, %d stops", c, m.stops-stops)
	}
	m.same(before, "second time")
	for name, want := range map[string]string{
		claudeFile:  `"OTEL_EXPORTER_OTLP_ENDPOINT": "http://127.0.0.1:47318"`,
		codexFile:   `exporter = { otlp-http = { endpoint = "http://127.0.0.1:47318/v1/logs", protocol = "json" } }`,
		codeFile:    `"github.copilot.chat.otel.otlpEndpoint": "http://127.0.0.1:47318"`,
		machineFile: `"chat.agentHost.otel.otlpEndpoint": "http://127.0.0.1:47318"`,
		serviceFile: `"OTEL_EXPORTER_OTLP_ENDPOINT": "http://127.0.0.1:47318"`,
		profile:     `export COPILOT_OTEL_FILE_EXPORTER_PATH='` + m.path("forge/telemetry/copilot-cli.jsonl") + `'`,
	} {
		if !strings.Contains(m.read(name), want) {
			t.Errorf("%s without %s:\n%s", name, want, m.read(name))
		}
	}
	if strings.Contains(m.read(machineFile), "github.copilot") {
		t.Error("the Local agent does not read the machine settings")
	}
}

// Lo que decide qué llega a Forge, letra por letra: sin prompts ni salida de los comandos.
// Y los ficheros que crea Forge, donde la persona puede acabar poniendo claves, son suyos.
func TestWhatIsWritten(t *testing.T) {
	m := newMachine(t, nil)
	m.install()
	const codex = `[otel]
log_user_prompt = false
metrics_exporter = "none"
tool_result = { max_bytes = 0 }
exporter = { otlp-http = { endpoint = "http://127.0.0.1:47318/v1/logs", protocol = "json" } }
trace_exporter = { otlp-http = { endpoint = "http://127.0.0.1:47318/v1/traces", protocol = "json" } }
`
	if got := m.read(codexFile); got != codex {
		t.Errorf("Codex:\n%s", got)
	}
	const claude = `"env": {
    "CLAUDE_CODE_ENABLE_TELEMETRY": "1",
    "OTEL_LOGS_EXPORTER": "otlp",
    "OTEL_METRICS_EXPORTER": "none",
    "OTEL_EXPORTER_OTLP_PROTOCOL": "http/json",
    "OTEL_EXPORTER_OTLP_ENDPOINT": "http://127.0.0.1:47318"
  }`
	if got := m.read(claudeFile); !strings.Contains(got, claude) {
		t.Errorf("Claude Code:\n%s", got)
	}
	if runtime.GOOS == "windows" {
		return // sin permisos POSIX
	}
	for _, name := range []string{claudeFile, codexFile, codeFile, machineFile, ".copilot/hooks/forge.json"} {
		info, err := os.Stat(m.path(name))
		m.must(err)
		if info.Mode().Perm() != 0o600 {
			t.Errorf("%s: %v", name, info.Mode().Perm())
		}
	}
}

// Lo que tiene una persona antes de Forge.
var people = map[string]map[string]string{
	"nothing": {},
	"empty files": {
		claudeFile: "", codexFile: "", codeFile: "", machineFile: "", profile: "", serviceFile: "{}",
	},
	"comments, trailing commas and no final newline": {
		claudeFile:  "{\"a\":1}",
		codexFile:   "model = \"m\" # el mío\n\n[otel] # nada aún\nenvironment = \"dev\"\nexporter = \"none\" # apagado\nlog_user_prompt = true\n\n[mcp_servers.x]\ncommand = \"echo\"",
		codeFile:    "{\n  // uno\n  \"a\": 1, /* dos */\n  \"chat.agentHost.otel.captureContent\": true, // tres\n}",
		machineFile: "// solo\n{}",
		profile:     "export A=1",
		".zshrc":    "# mío\n\n",
		fishFile:    "set -gx A 1",
		serviceFile: "{\"env\":{\"A\":\"1\"},\"port\":1}",
	},
	"keys in another order, CRLF and BOM": {
		claudeFile: "\ufeff{\r\n\t\"hooks\": {\"SessionStart\": [{\"hooks\": [{\"type\": \"command\", \"command\": \"mine\"}]}], \"Stop\": []},\r\n\t\"env\": {\"OTEL_LOGS_EXPORTER\": \"none\", \"B\": \"2\"},\r\n\t\"statusLine\": {\"padding\": 2, \"command\": \"mine\", \"type\": \"command\"}\r\n}\r\n",
		codexFile:  "[otel]\r\nmetrics_exporter = \"statsig\"\r\n",
		codeFile:   "\ufeff{\r\n\r\n    \"github.copilot.chat.otel.exporterType\": \"file\", \"github.copilot.chat.otel.enabled\": false }\r\n",
		profile:    "export A=1\r\n",
	},
	"empty objects": {
		claudeFile: `{"env": {}, "hooks": {"SessionStart": []}, "statusLine": null}`,
		codexFile:  "[otel]\n",
	},
}

func TestUninstallLeavesEveryFileAsItWas(t *testing.T) {
	for name, files := range people {
		t.Run(name, func(t *testing.T) {
			m := newMachine(t, files)
			before := m.snapshot()
			m.install()
			for kind := range m.tools {
				if s := m.state(kind); s.State != harnesscfg.Applied {
					t.Fatalf("%s: %+v", kind, s)
				}
			}
			if !json.Valid(bytes.TrimPrefix([]byte(m.read(claudeFile)), []byte("\ufeff"))) {
				t.Fatalf("Claude Code would ignore\n%s", m.read(claudeFile))
			}
			// Otra versión, en otro puerto y con el binario en otra carpeta: sustituye lo suyo.
			m.env.Port, m.env.ForgeExe = 47320, "/opt/forge"
			m.install()
			if all := strings.Join(slices.Collect(maps.Values(m.snapshot())), ""); strings.Contains(all, "47318") || strings.Contains(all, "my bin") {
				t.Fatalf("something of the previous version is left:\n%s", all)
			}
			m.remove()
			m.same(before, "after uninstalling")
			m.remove()
			m.same(before, "uninstalling twice")
		})
	}
}

// Lo mismo con ficheros generados: lo que tenga la persona, se entienda o no, vaya o no a
// otro destino.
func TestUninstallLeavesAnyFileAsItWas(t *testing.T) {
	applied := 0
	for seed := range uint64(60) {
		r := rand.New(rand.NewPCG(seed, 3))
		files := map[string]string{}
		add := func(name string, s func() string) {
			if r.IntN(5) > 0 {
				files[name] = s()
			}
		}
		add(claudeFile, func() string { return cfgtest.JSON(r, r.IntN(8) > 0, "env", "hooks", "statusLine") })
		add(codexFile, func() string {
			return cfgtest.TOML(r, "otel", `exporter = "none"`, `metrics_exporter = "none"`, `log_user_prompt = true`, `trace_exporter = { otlp-grpc = { endpoint = "x" } }`)
		})
		add(codeFile, func() string {
			return cfgtest.JSON(r, false, "chat.agentHost.otel.enabled", "chat.agentHost.otel.exporterType", "github.copilot.chat.otel.outfile", "github.copilot.chat.otel.enabled")
		})
		add(machineFile, func() string { return cfgtest.JSON(r, false, "chat.agentHost.otel.enabled") })
		for _, name := range []string{profile, ".bashrc", fishFile} {
			add(name, func() string {
				return strings.Repeat("# x\n", r.IntN(3)) + []string{"", "export A=1", "\n\n"}[r.IntN(3)]
			})
		}
		m := newMachine(t, files)
		before := m.snapshot()
		if seed%2 == 1 { // ya tenía Forge, de una versión anterior
			if err := m.previousVersion(); err != nil {
				if _, ok := errors.AsType[*harnesscfg.ManualError](err); !ok {
					t.Fatal(err)
				}
			}
		}
		m.apply()
		for kind := range m.tools {
			if i, err := m.tools[kind].Inspect(context.Background(), m.env); err == nil && i.State == harnesscfg.Applied {
				applied++
			}
		}
		after := m.snapshot()
		m.apply()
		m.same(after, "second time")
		m.remove()
		m.same(before, "after uninstalling")
	}
	if applied < 150 {
		t.Errorf("only %d tools were configured", applied)
	}
}

func TestReinstallingRestoresTheLastEdit(t *testing.T) {
	m := newMachine(t, people["comments, trailing commas and no final newline"])
	m.install()
	m.remove()
	m.write(claudeFile, `{"a":2, "env": {"OTEL_LOGS_EXPORTER": "none"}}`)
	m.write(codexFile, "model = \"other\"\n[otel]\nlog_user_prompt = true")
	m.write(codeFile, "{ /* otro */ }")
	m.write(profile, "export B=2")
	m.write(serviceFile, `{"port":2}`)
	edited := m.snapshot()
	m.install()
	m.remove()
	m.same(edited, "after reinstalling")
}

func TestWhatThePersonChangesLaterStays(t *testing.T) {
	m := newMachine(t, nil)
	m.install()
	replace := func(name, old, next string) {
		t.Helper()
		s := m.read(name)
		if !strings.Contains(s, old) {
			t.Fatalf("%s without %q:\n%s", name, old, s)
		}
		m.write(name, strings.Replace(s, old, next, 1))
	}
	replace(claudeFile, "{\n", "{\n  \"model\": \"opus\",\n")
	replace(codexFile, "[otel]\n", "model = \"m\"\n\n[otel]\nenvironment = \"dev\"\n")
	replace(codeFile, "{\n", "{\n    // mía\n    \"editor.fontSize\": 12,\n")
	replace(profile, "# >>> forge copilot", "export MINE=1\n# >>> forge copilot")
	m.write(".codex/hooks.json", "{}")
	m.remove()
	for name, want := range map[string]string{
		claudeFile: "{\n  \"model\": \"opus\"\n}\n",
		codexFile:  "model = \"m\"\n\n[otel]\nenvironment = \"dev\"\n",
		codeFile:   "{\n    // mía\n    \"editor.fontSize\": 12\n}\n",
		profile:    "export MINE=1\n",
	} {
		if got := m.read(name); got != want {
			t.Errorf("%s = %q, want %q", name, got, want)
		}
	}
	all := strings.Join(slices.Collect(maps.Values(m.snapshot())), "")
	if strings.Contains(strings.ToLower(all), "forge") || strings.Contains(all, "otlp") {
		t.Errorf("something of Forge is left:\n%s", all)
	}
}

// Un equipo que ya tenía Forge (la statusline y el exportador a fichero) y en el que la
// persona ha tocado sus ajustes desde entonces: desinstalar devuelve lo último suyo, no lo
// de antes de la primera instalación.
func TestUpgradeKeepsTheLastEdit(t *testing.T) {
	const (
		oldEnv = `"env": {"CLAUDE_CODE_ENABLE_TELEMETRY": "1", "OTEL_EXPORTER_OTLP_ENDPOINT": "` + foreign + `"}`
		newEnv = `"env": {"CLAUDE_CODE_ENABLE_TELEMETRY": "0", "OTEL_EXPORTER_OTLP_PROTOCOL": "grpc", "OTEL_LOGS_EXPORTER": "none"}`
		oldVS  = `"chat.agentHost.otel.enabled": true, "chat.agentHost.otel.otlpEndpoint": "` + foreign + `"`
		newVS  = `"chat.agentHost.otel.enabled": false, "chat.agentHost.otel.exporterType": "console"`
	)
	for name, c := range map[string]struct{ claude, claudeNow, code, codeNow string }{
		"added later":              {`{"a": 1}`, `{"a": 1, ` + newEnv + `}`, `{"a": 1}`, `{"a": 1, ` + newVS + `}`},
		"a destination taken away": {`{` + oldEnv + `, "a": 1}`, `{"a": 1}`, `{` + oldVS + `, "a": 1}`, `{"a": 1}`},
		"a destination replaced":   {`{` + oldEnv + `}`, `{` + newEnv + `}`, `{` + oldVS + `}`, `{` + newVS + `}`},
		"in a file made by Forge":  {"", `{` + newEnv + `}`, "", `{` + newVS + `}`},
	} {
		t.Run(name, func(t *testing.T) {
			files := map[string]string{}
			if c.claude != "" {
				files = map[string]string{claudeFile: c.claude, codeFile: c.code}
			}
			m := newMachine(t, files)
			m.must(m.previousVersion())
			// La persona edita el fichero, con lo de Forge dentro.
			edit := func(name, was, now string) {
				t.Helper()
				d, err := jsonc.Parse([]byte(m.read(name)))
				m.must(err)
				before, err := jsonc.Parse([]byte(was))
				m.must(err)
				after, err := jsonc.Parse([]byte(now))
				m.must(err)
				keys := func(d *jsonc.Doc) map[string]any { v, _ := d.Get(); return v.(map[string]any) }
				for k := range keys(before) {
					d.Delete(k)
				}
				for k, v := range keys(after) {
					m.must(d.Set(v, k))
				}
				m.write(name, string(d.Bytes()))
			}
			edit(claudeFile, c.claude, c.claudeNow)
			edit(codeFile, c.code, c.codeNow)
			for i := range 2 {
				m.install()
				for _, kind := range []string{"claude_code", "copilot_vscode"} {
					if s := m.state(kind); s.State != harnesscfg.Applied {
						t.Fatalf("%s, time %d: %+v", kind, i+1, s)
					}
				}
				if s := m.read(claudeFile) + m.read(codeFile); strings.Contains(s, foreign) {
					t.Fatalf("a destination that was taken away is back:\n%s", s)
				}
			}
			m.remove()
			for name, want := range map[string]string{claudeFile: c.claudeNow, codeFile: c.codeNow} {
				var got, wanted map[string]any
				m.must(errors.Join(json.Unmarshal([]byte(m.read(name)), &got), json.Unmarshal([]byte(want), &wanted)))
				if !reflect.DeepEqual(got, wanted) {
					t.Errorf("%s: %v, want %v", name, got, wanted)
				}
			}
		})
	}
}

// Con otro destino desde el principio y Forge a la espera; luego la persona lo quita.
func TestForgeSteppingIn(t *testing.T) {
	m := newMachine(t, map[string]string{claudeFile: `{"env": {"CLAUDE_CODE_ENABLE_TELEMETRY": "1", "OTEL_EXPORTER_OTLP_ENDPOINT": "` + foreign + `"}, "a": 1}`})
	m.install()
	if s := m.state("claude_code"); s.State != harnesscfg.OtherDestination {
		t.Fatalf("state = %+v", s)
	}
	d, err := jsonc.Parse([]byte(m.read(claudeFile)))
	m.must(err)
	d.Delete("env")
	m.write(claudeFile, string(d.Bytes()))
	for range 2 {
		m.install()
		if s := m.state("claude_code"); s.State != harnesscfg.Applied || strings.Contains(m.read(claudeFile), foreign) {
			t.Fatalf("state = %+v:\n%s", s, m.read(claudeFile))
		}
	}
	if m.remove(); strings.Contains(m.read(claudeFile), "env") || !strings.Contains(m.read(claudeFile), `"a": 1`) {
		t.Fatalf("left:\n%s", m.read(claudeFile))
	}
}

// La persona cambia una variable con lo de Forge puesto. Si con ella envía su telemetría a
// otro sitio, Forge se retira y la suya sigue saliendo; si no, Forge vuelve a poner la suya.
// En los dos casos, desinstalar deja la de la persona.
func TestAChangedVariableIsNotLost(t *testing.T) {
	const (
		enable, metrics, logs = "CLAUDE_CODE_ENABLE_TELEMETRY", "OTEL_METRICS_EXPORTER", "OTEL_LOGS_EXPORTER"
		protocol              = "OTEL_EXPORTER_OTLP_PROTOCOL"
	)
	for name, c := range map[string]struct {
		original, set map[string]string
		elsewhere     bool
		// left es lo que queda al desinstalar.
		left map[string]string
	}{
		"prometheus": {nil, map[string]string{metrics: "prometheus"}, true, map[string]string{enable: "1", metrics: "prometheus"}},
		"console":    {nil, map[string]string{logs: "console"}, true, map[string]string{enable: "1", logs: "console"}},
		"traces":     {nil, map[string]string{"OTEL_TRACES_EXPORTER": "console"}, true, map[string]string{enable: "1", "OTEL_TRACES_EXPORTER": "console"}},
		"metrics to a collector": {
			nil, map[string]string{metrics: "otlp", "OTEL_EXPORTER_OTLP_METRICS_ENDPOINT": foreign}, true,
			map[string]string{enable: "1", metrics: "otlp", "OTEL_EXPORTER_OTLP_METRICS_ENDPOINT": foreign, protocol: "http/json"},
		},
		"logs to a collector": {
			nil, map[string]string{"OTEL_EXPORTER_OTLP_LOGS_ENDPOINT": foreign}, true,
			map[string]string{enable: "1", logs: "otlp", "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT": foreign, protocol: "http/json"},
		},
		"telemetry off": {nil, map[string]string{enable: "0"}, false, map[string]string{enable: "0"}},
		"no logs":       {nil, map[string]string{logs: "none"}, false, map[string]string{logs: "none"}},
		// Sueltas de antes, con la telemetría apagada: no enviaban nada.
		"loose from before": {
			map[string]string{metrics: "prometheus", "OTEL_TRACES_EXPORTER": "otlp"}, nil, false,
			map[string]string{metrics: "prometheus", "OTEL_TRACES_EXPORTER": "otlp"},
		},
	} {
		t.Run(name, func(t *testing.T) {
			original, err := json.Marshal(map[string]any{"env": maps.Collect(maps.All(c.original)), "a": 1})
			if err != nil {
				t.Fatal(err)
			}
			m := newMachine(t, map[string]string{claudeFile: string(original)})
			m.install()
			d, err := jsonc.Parse([]byte(m.read(claudeFile)))
			m.must(err)
			for k, v := range c.set {
				m.must(d.Set(v, "env", k))
			}
			m.write(claudeFile, string(d.Bytes()))
			env := func() map[string]string {
				var s struct{ Env map[string]string }
				m.must(json.Unmarshal([]byte(m.read(claudeFile)), &s))
				return s.Env
			}
			want := harnesscfg.Applied
			if c.elsewhere {
				want = harnesscfg.OtherDestination
				if s := m.state("claude_code"); s.State != want {
					t.Errorf("before applying: %+v", s)
				}
			}
			for i := range 3 {
				m.install()
				if s := m.state("claude_code"); s.State != want {
					t.Fatalf("time %d: %+v", i+1, s)
				}
				if c.elsewhere && !maps.Equal(env(), c.left) {
					t.Fatalf("time %d: %v, want %v", i+1, env(), c.left)
				}
			}
			m.remove()
			if !maps.Equal(env(), c.left) {
				t.Errorf("left %v, want %v", env(), c.left)
			}
			if s := m.read(claudeFile); strings.Contains(s, "forge") || strings.Contains(s, "127.0.0.1") {
				t.Errorf("something of Forge is left:\n%s", s)
			}
		})
	}
}

// Lo mismo en Codex y en VS Code.
func TestAChangedSettingIsNotLost(t *testing.T) {
	m := newMachine(t, map[string]string{codexFile: "model = \"m\"\n", codeFile: "{}"})
	m.install()
	m.write(codexFile, strings.NewReplacer(`metrics_exporter = "none"`, `metrics_exporter = "statsig"`, "log_user_prompt = false", "log_user_prompt = true").Replace(m.read(codexFile)))
	m.write(codeFile, strings.Replace(m.read(codeFile), `"chat.agentHost.otel.exporterType": "otlp-http"`, `"chat.agentHost.otel.exporterType": "console"`, 1))
	for range 2 {
		m.install()
		for _, kind := range []string{"codex", "copilot_vscode"} {
			if s := m.state(kind); s.State != harnesscfg.Applied {
				t.Fatalf("%s: %+v", kind, s)
			}
		}
	}
	m.remove()
	if got := m.read(codexFile); got != "model = \"m\"\n\n[otel]\nlog_user_prompt = true\nmetrics_exporter = \"statsig\"\n" {
		t.Errorf("Codex: %q", got)
	}
	if got := m.read(codeFile); got != "{\n    \"chat.agentHost.otel.exporterType\": \"console\"\n}" {
		t.Errorf("VS Code: %q", got)
	}

	// Y si en VS Code la envía a un fichero suyo, sigue encendida.
	m = newMachine(t, map[string]string{codeFile: "{}"})
	m.install()
	m.write(codeFile, strings.Replace(m.read(codeFile), "{", `{"chat.agentHost.otel.outfile": "/srv/secret.jsonl",`, 1))
	for range 2 {
		m.install()
		if s := m.state("copilot_vscode"); s.State != harnesscfg.OtherDestination {
			t.Fatalf("state = %+v", s)
		}
		if s := m.read(codeFile); !strings.Contains(s, `"chat.agentHost.otel.enabled": true`) || strings.Contains(s, "127.0.0.1") {
			t.Fatalf("settings:\n%s", s)
		}
	}
}

// Quien envía su telemetría a otro sitio la conserva: ni se toca ni se enseña su valor.
func TestAnotherDestinationIsKept(t *testing.T) {
	const all = "claude_code codex copilot_cli copilot_vscode opencode"
	cases := []struct {
		name  string
		files map[string]string
		vars  map[string]string
		// kinds son las herramientas que van a otro sitio.
		kinds string
	}{
		{"Claude settings", map[string]string{claudeFile: `{"env": {"CLAUDE_CODE_ENABLE_TELEMETRY": "1", "OTEL_LOGS_EXPORTER": "otlp", "OTEL_METRICS_EXPORTER": "none", "OTEL_EXPORTER_OTLP_PROTOCOL": "http/json", "OTEL_EXPORTER_OTLP_ENDPOINT": "` + foreign + `"}}`}, nil, "claude_code"},
		{"Claude settings, default collector", map[string]string{claudeFile: `{"env": {"CLAUDE_CODE_ENABLE_TELEMETRY": "true", "OTEL_METRICS_EXPORTER": "prometheus"}}`}, nil, "claude_code"},
		{"Claude settings, a lookalike", map[string]string{claudeFile: `{"env": {"CLAUDE_CODE_ENABLE_TELEMETRY": "1", "OTEL_EXPORTER_OTLP_ENDPOINT": "http://localhost:47318"}}`}, nil, "claude_code"},
		{"Claude from the shell", map[string]string{".zshrc": "export CLAUDE_CODE_ENABLE_TELEMETRY=1 OTEL_LOGS_EXPORTER=console\n"}, nil, "claude_code"},
		{"everything from the shell", map[string]string{".zshrc": "export CLAUDE_CODE_ENABLE_TELEMETRY=1\nexport OTEL_EXPORTER_OTLP_ENDPOINT=\"" + foreign + "\" # mío\n"}, nil, "claude_code copilot_cli copilot_vscode opencode"},
		{"everything from this process", nil, map[string]string{"CLAUDE_CODE_ENABLE_TELEMETRY": "1", "OTEL_EXPORTER_OTLP_ENDPOINT": foreign}, "claude_code copilot_cli copilot_vscode opencode"},
		{"the standard variable, with Claude Code off", map[string]string{".bash_profile": "OTEL_EXPORTER_OTLP_ENDPOINT='" + foreign + "'; export OTEL_EXPORTER_OTLP_ENDPOINT"}, nil, "copilot_cli copilot_vscode opencode"},
		{"fish", map[string]string{".config/fish/config.fish": "set -gx OTEL_EXPORTER_OTLP_ENDPOINT " + foreign}, nil, "copilot_cli copilot_vscode opencode"},
		{"not a setting", map[string]string{".zshrc": "# export OTEL_EXPORTER_OTLP_ENDPOINT=" + foreign + "\nexport MY_OTEL_EXPORTER_OTLP_ENDPOINT=x OTEL_EXPORTER_OTLP_ENDPOINT=\n"}, nil, ""},
		{"quoted whole", map[string]string{".zshrc": "export \"OTEL_EXPORTER_OTLP_ENDPOINT=" + foreign + "\""}, nil, "copilot_cli copilot_vscode opencode"},
		{"quoted whole, single", map[string]string{".zshrc": "[ -t 0 ] && export A=1 'OTEL_EXPORTER_OTLP_ENDPOINT=" + foreign + "'"}, nil, "copilot_cli copilot_vscode opencode"},
		{"inside an if, in two lines", map[string]string{".bashrc": "if true; then export A=\"#1\" \\\n OTEL_EXPORTER_OTLP_ENDPOINT=" + foreign + "; fi"}, nil, "copilot_cli copilot_vscode opencode"},
		{"after a command", map[string]string{".zshrc": "echo a # antes: OTEL_EXPORTER_OTLP_ENDPOINT=" + foreign + "\nexport A=1 # OTEL_EXPORTER_OTLP_ENDPOINT=" + foreign}, nil, ""},
		{"for one command", map[string]string{".zshrc": "OTEL_EXPORTER_OTLP_ENDPOINT=" + foreign + " mytool --login\nA=1 OTEL_EXPORTER_OTLP_ENDPOINT=\"" + foreign + "\" mytool"}, nil, ""},
		{"an argument", map[string]string{".zshrc": "mytool OTEL_EXPORTER_OTLP_ENDPOINT=" + foreign}, nil, ""},
		{"Claude, on in one place and off in another", map[string]string{".bashrc": "export CLAUDE_CODE_ENABLE_TELEMETRY=1 OTEL_LOGS_EXPORTER=console"}, map[string]string{"CLAUDE_CODE_ENABLE_TELEMETRY": "0", "OTEL_LOGS_EXPORTER": "none"}, "claude_code"},
		{"Copilot, on to a file or off", map[string]string{".zshrc": "export COPILOT_OTEL_EXPORTER_TYPE=file COPILOT_OTEL_ENABLED=false"}, nil, ""},
		{"Copilot file", map[string]string{".bashrc": "export COPILOT_OTEL_FILE_EXPORTER_PATH=/srv/secret.jsonl\n"}, nil, "copilot_cli"},
		{"Copilot exporter", nil, map[string]string{"COPILOT_OTEL_EXPORTER_TYPE": "otlp-http"}, "copilot_cli"},
		{"Copilot on, default collector", nil, map[string]string{"COPILOT_OTEL_ENABLED": "true"}, "copilot_cli"},
		{"Copilot with Forge's own variables", nil, map[string]string{"COPILOT_OTEL_ENABLED": "true", "COPILOT_OTEL_FILE_EXPORTER_PATH": "/home/x/forge/telemetry/vscode/copilot-chat.jsonl"}, ""},
		{"VS Code settings", map[string]string{codeFile: `{"chat.agentHost.otel.enabled": true, "chat.agentHost.otel.otlpEndpoint": "` + foreign + `"}`}, nil, "copilot_vscode"},
		{"VS Code, default collector", map[string]string{machineFile: `{"chat.agentHost.otel.enabled": true}`}, nil, "copilot_vscode"},
		{"opencode", map[string]string{serviceFile: `{"env": {"OTEL_EXPORTER_OTLP_ENDPOINT": "` + foreign + `"}}`}, nil, "opencode"},
		{"Codex", map[string]string{codexFile: "[otel]\nexporter = { otlp-http = { endpoint = \"" + foreign + "\", protocol = \"json\" } }\n"}, nil, "codex"},
		{"Codex, only metrics", map[string]string{codexFile: "[otel.metrics_exporter.otlp-grpc]\nendpoint = \"" + foreign + "\"\n"}, nil, "codex"},
		{"Codex, in a layout Forge does not write", map[string]string{codexFile: "otel = { trace_exporter = { otlp-grpc = { endpoint = \"" + foreign + "\" } } }\n"}, nil, "codex"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			m := newMachine(t, c.files)
			maps.Copy(m.vars, c.vars)
			before := m.snapshot()
			for _, kind := range strings.Fields(all) {
				want := harnesscfg.Missing
				if slices.Contains(strings.Fields(c.kinds), kind) {
					want = harnesscfg.OtherDestination
				}
				if s := m.state(kind); s.State != want || want == harnesscfg.OtherDestination && s.Where == "" {
					t.Errorf("%s: %+v, want %v", kind, s, want)
				}
			}
			for _, kind := range strings.Fields(c.kinds) {
				change, err := m.tools[kind].Apply(context.Background(), m.env)
				if err != nil || change.Telemetry || m.stops > 0 {
					t.Errorf("%s: %+v, %v", kind, change, err)
				}
			}
			// De telemetría, nada; la statusline y el plugin no tienen que ver.
			after := m.snapshot()
			for name := range after {
				if _, ok := before[name]; !ok && !strings.Contains(name, "/plugins/forge/") && name != claudeFile {
					t.Errorf("%s created", name)
				}
			}
			for name, content := range before {
				if after[name] != content && name != claudeFile {
					t.Errorf("%s changed:\n%s", name, after[name])
				}
			}
			m.apply()
			m.remove()
			m.same(before, "after uninstalling")
		})
	}
}

// El destino llega después que Forge: se retira lo de Forge, igual que si hubiera estado
// desde el principio.
func TestForgeSteppingAside(t *testing.T) {
	m := newMachine(t, people["comments, trailing commas and no final newline"])
	before := m.snapshot()
	m.install()
	m.vars["OTEL_EXPORTER_OTLP_ENDPOINT"], m.vars["CLAUDE_CODE_ENABLE_TELEMETRY"] = foreign, "1"
	m.write(codexFile, strings.Replace(m.read(codexFile), "http://127.0.0.1:47318/v1/logs", foreign, 1))
	m.install()
	after := m.snapshot()
	for _, name := range []string{codeFile, machineFile, serviceFile, profile, ".zshrc", fishFile} {
		if after[name] != before[name] {
			t.Errorf("%s = %q, want %q", name, after[name], before[name])
		}
	}
	for _, name := range []string{claudeFile, codexFile} {
		if strings.Contains(after[name], "127.0.0.1") {
			t.Errorf("Forge is still in %s:\n%s", name, after[name])
		}
	}
	if !strings.Contains(after[codexFile], foreign) || !strings.Contains(after[codexFile], "log_user_prompt = true") {
		t.Errorf("Codex lost its own settings:\n%s", after[codexFile])
	}
}

// Claude Code: una variable propia de los logs le gana a la general. Sin la telemetría
// encendida no es un destino, así que Forge pone encima la suya.
func TestClaudeSignalVariablesAreOverridden(t *testing.T) {
	const logs = "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT"
	for name, m := range map[string]*machine{
		"settings": newMachine(t, map[string]string{claudeFile: `{"env": {"` + logs + `": "` + foreign + `", "OTEL_EXPORTER_OTLP_LOGS_PROTOCOL": "grpc", "OTEL_EXPORTER_OTLP_METRICS_ENDPOINT": "` + foreign + `/metrics"}}`}),
		"shell":    newMachine(t, map[string]string{claudeFile: `{}`, ".zshenv": "export " + logs + "=" + foreign}),
	} {
		t.Run(name, func(t *testing.T) {
			before := m.snapshot()
			m.install()
			if s := m.read(claudeFile); !strings.Contains(s, `"`+logs+`": "http://127.0.0.1:47318/v1/logs"`) || strings.Contains(s, "grpc") {
				t.Fatalf("logs go elsewhere:\n%s", s)
			}
			if s := m.state("claude_code"); s.State != harnesscfg.Applied {
				t.Fatalf("state = %+v", s)
			}
			installed := m.read(claudeFile)
			m.remove()
			m.same(before, "after uninstalling")
			// Puesta después, con la telemetría en marcha, sí es un destino.
			m.write(claudeFile, strings.Replace(installed, "http://127.0.0.1:47318/v1/logs", foreign, 1))
			if s := m.state("claude_code"); s.State != harnesscfg.OtherDestination {
				t.Fatalf("state = %+v", s)
			}
		})
	}
}

// forge doctor lanzado desde Claude Code hereda las variables que Forge le puso.
func TestInsideClaudeCodeNothingChanges(t *testing.T) {
	m := newMachine(t, nil)
	m.install()
	var settings struct{ Env map[string]string }
	m.must(json.Unmarshal([]byte(m.read(claudeFile)), &settings))
	maps.Copy(m.vars, settings.Env)
	m.vars["OTEL_EXPORTER_OTLP_LOGS_ENDPOINT"] = m.env.URL("/v1/logs")
	before := m.snapshot()
	for kind := range m.tools {
		if s := m.state(kind); s.State != harnesscfg.Applied {
			t.Errorf("%s: %+v", kind, s)
		}
	}
	m.install()
	m.same(before, "inside Claude Code")
}

func TestCompanyPolicyWins(t *testing.T) {
	const (
		claude  = "/etc/claude-code/managed-settings.json"
		dropIn  = "/etc/claude-code/managed-settings.d/10.json"
		copilot = "/etc/github-copilot/managed-settings.json"
		codex   = "/etc/codex/managed_config.toml"
	)
	cases := []struct{ name, file, content, kinds string }{
		{"Claude, destination", claude, `{"env": {"OTEL_EXPORTER_OTLP_ENDPOINT": "` + foreign + `"}}`, "claude_code"},
		{"Claude, off, in a drop-in", dropIn, `{"env": {"CLAUDE_CODE_ENABLE_TELEMETRY": "0"}}`, "claude_code"},
		{"Claude, on without destination", claude, `{"env": {"CLAUDE_CODE_ENABLE_TELEMETRY": "true"}}`, ""},
		{"Claude, something else", claude, `{"permissions": {}}`, ""},
		{"Claude, unreadable", claude, `{`, ""},
		{"Copilot, destination", copilot, `{"telemetry": {"endpoint": "` + foreign + `"}}`, "copilot_cli copilot_vscode"},
		{"Copilot, file", copilot, `{"telemetry": {"filePath": "/x"}}`, "copilot_cli copilot_vscode"},
		{"Copilot, off", copilot, `{"telemetry": {"enabled": false}}`, "copilot_cli copilot_vscode"},
		{"Copilot, on without destination", copilot, `{"telemetry": {"enabled": true}}`, ""},
		{"Codex, destination", codex, "[otel.exporter.otlp-grpc]\nendpoint = \"" + foreign + "\"\n", "codex"},
		{"Codex, off", codex, "[otel]\ntrace_exporter = \"none\"\n", "codex"},
		{"Codex, something else", codex, "approval_policy = \"never\"\n", ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			m := newMachine(t, nil)
			m.install()
			p := m.env.System(c.file)
			m.must(os.MkdirAll(filepath.Dir(p), 0o755))
			m.must(os.WriteFile(p, []byte(c.content), 0o600))
			for kind := range m.tools {
				s := m.state(kind)
				if managed := slices.Contains(strings.Fields(c.kinds), kind); managed != (s.State == harnesscfg.Managed) || managed && filepath.Clean(s.Where) != filepath.Clean(p) {
					t.Errorf("%s: %+v", kind, s)
				}
			}
			m.install()
			for _, kind := range strings.Fields(c.kinds) {
				name := map[string]string{"claude_code": claudeFile, "copilot_vscode": codeFile, "codex": codexFile, "copilot_cli": profile}[kind]
				if raw, err := os.ReadFile(m.path(name)); err == nil && strings.Contains(string(raw), "127.0.0.1") {
					t.Errorf("%s still configured:\n%s", kind, raw)
				}
			}
			m.remove()
			m.same(newMachine(t, nil).snapshot(), "after uninstalling")
		})
	}
}

// Cada sistema tiene la política en su sitio.
func TestCompanyPolicyPlaces(t *testing.T) {
	const (
		claude  = `{"env": {"OTEL_EXPORTER_OTLP_ENDPOINT": "` + foreign + `"}}`
		copilot = `{"telemetry": {"enabled": false}}`
		codex   = "[otel]\nexporter = \"none\"\n"
	)
	for _, c := range []struct{ goos, file, content, kinds string }{
		{"darwin", "/Library/Application Support/ClaudeCode/managed-settings.json", claude, "claude_code"},
		{"darwin", "/Library/Application Support/ClaudeCode/managed-settings.d/1.json", claude, "claude_code"},
		{"darwin", "/Library/Application Support/GitHubCopilot/managed-settings.json", copilot, "copilot_cli copilot_vscode"},
		{"darwin", "/etc/codex/managed_config.toml", codex, "codex"},
		{"windows", `C:\Program Files\ClaudeCode/managed-settings.json`, claude, "claude_code"},
		{"windows", `C:\Program Files\GitHubCopilot/managed-settings.json`, copilot, "copilot_cli copilot_vscode"},
		{"windows", "~/.codex/managed_config.toml", codex, "codex"},
	} {
		m := newMachine(t, nil)
		m.env.GOOS, m.env.WSL = c.goos, false
		p := m.env.System(c.file)
		if rel, ok := strings.CutPrefix(c.file, "~/"); ok {
			p = m.path(rel)
		}
		m.must(os.MkdirAll(filepath.Dir(p), 0o755))
		m.must(os.WriteFile(p, []byte(c.content), 0o600))
		for _, kind := range strings.Fields(c.kinds) {
			if s := m.state(kind); s.State != harnesscfg.Managed || filepath.Clean(s.Where) != filepath.Clean(p) {
				t.Errorf("%s, %s: %+v", c.goos, c.file, s)
			}
		}
	}
}

// Lo que no se entiende no se toca, y se dice qué corregir y qué escribir.
func TestUnreadableFilesAreNotTouched(t *testing.T) {
	cases := []struct{ name, file, content, write, fix string }{
		{"Claude, broken", claudeFile, `{"env": `, "CLAUDE_CODE_ENABLE_TELEMETRY", "(línea 1)"},
		{"Claude, a comment: it would ignore the whole file", claudeFile, "{\n  // mío\n}", "CLAUDE_CODE_ENABLE_TELEMETRY", "Quita los comentarios"},
		{"Claude, a trailing comma", claudeFile, `{"a": 1,}`, "CLAUDE_CODE_ENABLE_TELEMETRY", "las comas finales"},
		{"Claude, env is a list", claudeFile, `{"env": []}`, "CLAUDE_CODE_ENABLE_TELEMETRY", "«env» y «hooks»"},
		{"Claude, hooks is a text", claudeFile, `{"hooks": "x"}`, "SessionStart", "«env» y «hooks»"},
		{"VS Code, broken", codeFile, `{"a" 1}`, "chat.agentHost.otel.enabled", "(línea 1)"},
		{"Codex, broken", codexFile, "model = ", "trace_exporter", "(línea 1)"},
		{"Codex, inline table", codexFile, "otel = { environment = \"dev\" }\n", "trace_exporter", "una clave por línea"},
		{"Codex, dotted keys", codexFile, "otel.environment = \"dev\"\n", "trace_exporter", "una clave por línea"},
		{"shell, half a block", profile, "# >>> forge copilot >>>\nexport A=1\n", "COPILOT_OTEL_FILE_EXPORTER_PATH", "Quita el bloque «# >>> forge copilot >>>»"},
		{"Copilot hooks of someone else", ".copilot/hooks/forge.json", `{"version": 1, "hooks": {"agentStop": [{"type": "command", "bash": "mine"}]}}`, "hook agentStop", "no es de Forge"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			m := newMachine(t, map[string]string{c.file: c.content})
			before := m.snapshot()
			_, manual := m.apply()
			if len(manual) == 0 {
				t.Fatal("no error")
			}
			for _, e := range manual {
				if filepath.Clean(e.Path) != m.path(c.file) || !strings.Contains(e.Write, c.write) {
					t.Errorf("%v: write %q", e, e.Write)
				}
				// En Windows, las rutas de un Linux simulado mezclan las dos barras.
				if h := filepath.FromSlash(e.Help()); !strings.Contains(h, m.path(c.file)) || !strings.Contains(h, c.fix) || !strings.HasSuffix(h, " y ejecuta forge doctor --fix") {
					t.Errorf("help: %s", h)
				}
			}
			if got := m.read(c.file); got != c.content {
				t.Fatalf("changed to %q", got)
			}
			m.remove()
			m.same(before, "after uninstalling")
		})
	}
}

// Un fichero que se rompe con lo de Forge dentro: no se toca, y se dice qué quitar. Si no
// tiene nada de Forge, desinstalar no tiene nada que decir.
func TestRemoveFromAFileThatCannotBeRead(t *testing.T) {
	cases := []struct{ kind, file, broken string }{
		{"claude_code", claudeFile, `{"a" 1`},
		{"codex", codexFile, "broken = \n"},
		{"copilot_vscode", codeFile, `{"a" 1`},
		{"copilot_vscode", machineFile, `{"a" 1`},
		{"opencode", serviceFile, `{"a" 1`},
	}
	for _, c := range cases {
		for name, content := range map[string]func(m *machine) string{
			"with Forge": func(m *machine) string { return c.broken + "\n" + m.read(c.file) },
			"without":    func(*machine) string { return c.broken },
		} {
			t.Run(c.file+" "+name, func(t *testing.T) {
				m := newMachine(t, nil)
				m.install()
				broken := content(m)
				m.write(c.file, broken)
				tool := m.tools[c.kind]
				if c.kind == "opencode" {
					tool = opencode.Tool{} // el suyo daría un error propio
				}
				_, err := tool.Remove(context.Background(), m.env)
				manual, ok := errors.AsType[*harnesscfg.ManualError](err)
				if ok != (name == "with Forge") || !ok && err != nil {
					t.Fatalf("err = %v", err)
				}
				if ok && (filepath.Clean(manual.Path) != m.path(c.file) || manual.Undo == "") {
					t.Errorf("%+v", manual)
				}
				if got := m.read(c.file); got != broken {
					t.Errorf("changed to %q", got)
				}
			})
		}
	}
	// Lo de versiones anteriores también es de Forge.
	m := newMachine(t, map[string]string{claudeFile: `{"statusLine": {"command": "\"C:/x/forge.exe\" statusline"}`, codeFile: `{"x.outfile": "C:\\Users\\ana\\forge\\telemetry\\vscode\\copilot-chat.jsonl"`})
	for _, kind := range []string{"claude_code", "copilot_vscode"} {
		if _, err := m.tools[kind].Remove(context.Background(), m.env); err == nil {
			t.Errorf("%s: no error", kind)
		}
	}
}

// Si no se entienden los ajustes de usuario, los de la distro se limpian igual.
func TestVSCodeGoesOnIfOneFileFails(t *testing.T) {
	m := newMachine(t, map[string]string{machineFile: "{}"})
	m.install()
	m.write(codeFile, "{,"+m.read(codeFile))
	if _, err := m.tools["copilot_vscode"].Remove(context.Background(), m.env); err == nil {
		t.Error("no error")
	}
	if got := m.read(machineFile); got != "{}" {
		t.Errorf("machine settings = %q", got)
	}
}

func TestVSCodeNeedsTheFolderHooks(t *testing.T) {
	m := newMachine(t, nil)
	m.install()
	m.must(os.Remove(m.path(".copilot/hooks/forge.json")))
	if s := m.state("copilot_vscode"); s.State != harnesscfg.Missing || filepath.Clean(s.Where) != m.path(".copilot/hooks/forge.json") {
		t.Fatalf("state = %+v", s)
	}
}

// No se encuentra el binario de opencode al desinstalar: su variable no se puede quitar, y se dice.
func TestRemoveWithoutOpencode(t *testing.T) {
	m := newMachine(t, nil)
	m.install()
	_, err := opencode.Tool{}.Remove(context.Background(), m.env)
	manual, ok := errors.AsType[*harnesscfg.ManualError](err)
	if !ok || manual.Path != m.path(serviceFile) || !strings.Contains(manual.Undo, "opencode service unset env OTEL_EXPORTER_OTLP_ENDPOINT") {
		t.Fatalf("err = %v", err)
	}
	for _, content := range []string{`{}`, `{"env": {"OTEL_EXPORTER_OTLP_ENDPOINT": "` + foreign + `"}}`} {
		m.write(serviceFile, content)
		if _, err := (opencode.Tool{}).Remove(context.Background(), m.env); err != nil {
			t.Errorf("%s: %v", content, err)
		}
	}
	m.must(os.Remove(m.path(serviceFile)))
	if _, err := (opencode.Tool{}).Remove(context.Background(), m.env); err != nil {
		t.Errorf("no file: %v", err)
	}
}

// Los ajustes de la persona llevan claves: un error dice dónde está el fallo, no qué hay.
func TestErrorsDoNotShowTheFile(t *testing.T) {
	const key = "sk-ant-SECRETO123"
	for _, c := range []struct{ kind, file, content string }{
		{"claude_code", claudeFile, `{"env": {"ANTHROPIC_AUTH_TOKEN": ` + key + `, "OTEL_EXPORTER_OTLP_ENDPOINT": "http://127.0.0.1:47318"}}`},
		{"claude_code", claudeFile, `{"env": {"ANTHROPIC_AUTH_TOKEN": "\x` + key + `", "OTEL_EXPORTER_OTLP_ENDPOINT": "http://127.0.0.1:47318"}}`},
		{"copilot_vscode", codeFile, `{"token": ` + key + `, "chat.agentHost.otel.otlpEndpoint": "http://127.0.0.1:47318"}`},
		{"codex", codexFile, "token = SECRETO123\nendpoint = \"http://127.0.0.1:47318/v1/logs\"\n"},
		{"codex", codexFile, "token = \"\\x" + key + "\"\nendpoint = \"http://127.0.0.1:47318/v1/logs\"\n"},
	} {
		m := newMachine(t, map[string]string{c.file: c.content})
		ctx, tool := context.Background(), m.tools[c.kind]
		_, inspect := tool.Inspect(ctx, m.env)
		_, apply := tool.Apply(ctx, m.env)
		_, remove := tool.Remove(ctx, m.env)
		finding := claudecode.StatuslineFinding(m.env)
		texts := map[string]string{"doctor": finding.Detail + finding.Fix}
		for name, err := range map[string]error{"inspect": inspect, "apply": apply, "remove": remove} {
			if err == nil || !strings.Contains(err.Error(), "line 1") {
				t.Errorf("%s %s: %v", c.kind, name, err)
				continue
			}
			texts[name] = err.Error()
			manual, _ := harnesscfg.ByHand(err)
			for _, e := range manual {
				texts[name] += e.Help()
			}
		}
		for name, s := range texts {
			if strings.Contains(s, "sk-") || strings.Contains(s, "SECRETO") {
				t.Errorf("%s %s shows the key: %s", c.kind, name, s)
			}
		}
	}
}

// Lo que dejó una versión anterior no es otro destino: se sustituye, también lo que trae
// Settings Sync de otro equipo.
func TestVSCodeFileExporterIsReplaced(t *testing.T) {
	const mine = "{\n    \"github.copilot.chat.otel.exporterType\": \"console\",\n    \"a\": 1\n}\n"
	m := newMachine(t, map[string]string{codeFile: mine, serverEnv: "export A=1"})
	before := m.snapshot()
	outfile := vscode.OutFile("linux", m.env.ForgeHome)
	_, err := vscode.ApplySettings(m.path(codeFile), outfile)
	m.must(err)
	_, err = vscode.ApplyServerEnv(m.path(serverEnv), outfile, m.env.ForgeExe)
	m.must(err)
	if s := m.state("copilot_vscode"); s.State != harnesscfg.Missing {
		t.Fatalf("state = %+v", s)
	}
	m.install()
	if s := m.read(codeFile); strings.Contains(s, "outfile") || strings.Contains(s, "captureContent") || strings.Contains(s, `"file"`) {
		t.Errorf("file exporter left:\n%s", s)
	}
	if got := m.read(serverEnv); got != "export A=1" {
		t.Errorf("server-env-setup = %q", got)
	}
	m.remove()
	m.same(before, "after uninstalling")

	m = newMachine(t, map[string]string{codeFile: `{
    "a": 1,
    "github.copilot.chat.otel.enabled": true,
    "github.copilot.chat.otel.exporterType": "file",
    "github.copilot.chat.otel.outfile": "C:\\Users\\ana\\forge\\telemetry\\vscode\\copilot-chat.jsonl",
    "github.copilot.chat.otel.captureContent": false
}
`})
	m.install()
	m.remove()
	if got := m.read(codeFile); got != "{\n    \"a\": 1\n}\n" {
		t.Errorf("synced from another machine: %q", got)
	}
}

// El agente Local puede ir a otro sitio él solo: los demás se cuentan.
func TestVSCodeLocalAgentGoesItsOwnWay(t *testing.T) {
	for name, m := range map[string]*machine{
		"settings": newMachine(t, map[string]string{codeFile: `{"github.copilot.chat.otel.enabled": true, "github.copilot.chat.otel.otlpEndpoint": "` + foreign + `"}`}),
		"variable": newMachine(t, map[string]string{".zshrc": "export COPILOT_OTEL_ENDPOINT=" + foreign}),
	} {
		t.Run(name, func(t *testing.T) {
			m.install()
			if s := m.state("copilot_vscode"); s.State != harnesscfg.Applied || s.Where == "" {
				t.Fatalf("state = %+v", s)
			}
			s := m.read(codeFile)
			if !strings.Contains(s, `"chat.agentHost.otel.otlpEndpoint": "http://127.0.0.1:47318"`) || strings.Contains(s, `"github.copilot.chat.otel.otlpEndpoint": "http://127.0.0.1`) {
				t.Fatalf("settings:\n%s", s)
			}
		})
	}
}

func TestOpencodeIsNotInterrupted(t *testing.T) {
	m := newMachine(t, nil)
	m.busy = true
	if c := m.install(); !c.Deferred || m.stops > 0 || m.state("opencode").State != harnesscfg.Missing {
		t.Fatalf("busy: %+v, %d stops", c, m.stops)
	}
	m.busy = false
	if c := m.install(); c.Deferred || m.stops != 1 || m.state("opencode").State != harnesscfg.Applied {
		t.Fatalf("free: %+v, %d stops", c, m.stops)
	}
	oc := m.tools["opencode"].(opencode.Tool)
	if cut, err := oc.Interrupts(context.Background(), m.env); cut || err != nil {
		t.Fatalf("Interrupts, free = %v, %v", cut, err)
	}
	m.busy = true // y con la configuración ya buena, ni se le pregunta
	if cut, err := oc.Interrupts(context.Background(), m.env); !cut || err != nil {
		t.Fatalf("Interrupts, busy = %v, %v", cut, err)
	}
	if c := m.install(); c.Deferred || m.stops != 1 {
		t.Fatalf("already configured: %+v, %d stops", c, m.stops)
	}
}

// Sin saber de quién es la configuración no se toca la de quien lanza el proceso.
func TestNothingIsWrittenWithoutAHome(t *testing.T) {
	home := t.TempDir()
	for _, d := range []string{".claude", ".codex", ".config/Code/User", ".config/opencode", ".vscode-server"} {
		if err := os.MkdirAll(filepath.Join(home, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("XDG_CONFIG_HOME", "")
	t.Chdir(home)
	run := func(context.Context, []string, ...string) ([]byte, error) {
		t.Error("opencode executed")
		return nil, nil
	}
	for _, e := range []harnesscfg.Env{{}, {UserHome: home}, {ForgeHome: home}, {UserHome: ".", ForgeHome: "forge"}} {
		for _, tool := range All(run) {
			for name, op := range map[string]func(context.Context, harnesscfg.Env) (harnesscfg.Change, error){"apply": tool.Apply, "remove": tool.Remove} {
				if _, err := op(context.Background(), e); !errors.Is(err, harnesscfg.ErrNoHome) {
					t.Errorf("%s %s: %v", tool.Kind(), name, err)
				}
			}
			if _, err := tool.Inspect(context.Background(), e); !errors.Is(err, harnesscfg.ErrNoHome) {
				t.Errorf("%s inspect: %v", tool.Kind(), err)
			}
		}
	}
	if err := filepath.WalkDir(home, func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			t.Errorf("%s written", p)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
}
