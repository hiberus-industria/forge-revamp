package tools

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/opencode"
	"github.com/hiberus-industria/forge/cli/internal/journal"
)

// realMachine es un equipo temporal con las herramientas de verdad, contra el modelo simulado.
type realMachine struct {
	*machine
	model string
}

// Las herramientas de verdad, con lo que escribe Apply y nada más: su uso llega a Forge, y
// Remove las deja como estaban aunque hayan escrito en su configuración entre medias.
//
// Con FORGE_HARNESS_E2E (la carpeta tools/otlp-viability) y FORGE_BIN (forge compilado), y
// las cuatro de terminal instaladas. El home es temporal.
func TestRealTools(t *testing.T) {
	suite, bin := os.Getenv("FORGE_HARNESS_E2E"), os.Getenv("FORGE_BIN")
	if suite == "" || bin == "" {
		t.Skip("FORGE_HARNESS_E2E or FORGE_BIN not set")
	}
	model := freePort(t)
	r := &realMachine{model: fmt.Sprintf("http://127.0.0.1:%d", model)}
	r.machine = newMachine(t, map[string]string{
		codexFile:                        "model = \"mock\"\nmodel_provider = \"mock\"\n\n[model_providers.mock]\nname = \"mock\"\nbase_url = \"" + r.model + "/v1\"\nenv_key = \"PROBE_KEY\"\nwire_api = \"responses\"\n\n[analytics]\nenabled = false",
		".config/opencode/opencode.json": `{"provider": {"mock": {"npm": "@ai-sdk/openai-compatible", "name": "mock", "options": {"baseURL": "` + r.model + `/v1", "apiKey": "k"}, "models": {"m": {"name": "m", "limit": {"context": 100000, "output": 1000}}}}}}`,
		".profile":                       "export MINE=1",
		"w/keep":                         "",
	})
	r.env.ForgeExe, r.env.WSL = bin, false
	r.env.Port = 47330 // de los de Forge
	for !portFree(r.env.Port) {
		r.env.Port++
	}
	r.must(os.MkdirAll(r.env.ForgeHome, 0o755))
	r.must(os.WriteFile(filepath.Join(r.env.ForgeHome, "config.toml"), fmt.Appendf(nil, "[telemetry]\nport = %d\n", r.env.Port), 0o600))
	r.start("python3", filepath.Join(suite, "model.py"), fmt.Sprint(model), filepath.Join(t.TempDir(), "calls.jsonl"))
	r.start(bin, "receiver")
	r.waitPort(model)
	r.waitPort(r.env.Port)
	r.tools = map[string]harnesscfg.Tool{}
	for _, tool := range All(r.opencode) {
		r.tools[tool.Kind()] = tool
	}
	t.Cleanup(func() { _ = r.command(context.Background(), "opencode", "service", "stop").Run() })
	before := r.snapshot()

	r.install()
	for kind := range r.tools {
		if s := r.state(kind); s.State != harnesscfg.Applied {
			t.Fatalf("%s: %+v", kind, s)
		}
	}

	r.run("claude", "-p", "--model", "haiku", "Responde solo: 1")
	r.arrives("claude_code", journal.Call)
	r.arrives("claude_code", journal.Folder)
	r.run("codex", "exec", "--skip-git-repo-check", "Responde solo: 1")
	r.arrives("codex", journal.Call)
	r.run("opencode", "service", "start") // sin él, «run» no lee la configuración del servicio
	r.run("opencode", "run", "-m", "mock/m", "--title", "x", "Responde solo: 1")
	r.arrives("opencode", journal.Call)
	// La variable de Copilot CLI llega por el shell de la persona, que lee .profile.
	r.run("sh", "-lc", "copilot -p 'Responde solo: 1' --allow-all-tools -s --no-auto-update")
	if raw, err := os.ReadFile(filepath.Join(r.env.ForgeHome, "telemetry", "copilot-cli.jsonl")); err != nil || !strings.Contains(string(raw), "gen_ai.usage.output_tokens") {
		t.Errorf("Copilot CLI: %v, %d bytes", err, len(raw))
	}

	// Con el mismo valor no se para su servicio; con otro, no mientras responde.
	status := func() string {
		out, err := r.command(context.Background(), "opencode", "service", "status").Output()
		r.must(err)
		return strings.TrimSpace(string(out))
	}
	up := status()
	if r.install(); !strings.HasPrefix(up, "http") || status() != up {
		t.Errorf("opencode service: %q, then %q", up, status())
	}
	answer := r.command(context.Background(), "opencode", "run", "-m", "mock/m", "--title", "y", "Responde solo: LARGO")
	r.must(answer.Start())
	oc := r.tools["opencode"].(opencode.Tool)
	other := r.env
	other.Port++
	r.waitUntil("opencode answering", func() bool {
		cut, err := oc.Interrupts(context.Background(), r.env)
		return err == nil && cut
	})
	if c, err := oc.Apply(context.Background(), other); err != nil || !c.Deferred {
		t.Errorf("answering: %+v, %v", c, err)
	}
	if err := answer.Wait(); err != nil {
		t.Errorf("the answer was cut: %v", err)
	}
	if c, err := oc.Apply(context.Background(), other); err != nil || c.Deferred || status() == up {
		t.Errorf("free: %+v, %v, service %q", c, err, status())
	}

	// Codex cambia su configuración con lo de Forge puesto.
	r.run("codex", "mcp", "add", "mine", "--", "echo")
	r.run("codex", "features", "enable", "goals")
	r.remove()
	after := r.snapshot()
	for _, name := range []string{".profile", ".config/opencode/opencode.json"} {
		if after[name] != before[name] {
			t.Errorf("%s = %q", name, after[name])
		}
	}
	if strings.Contains(after[serviceFile], "env") { // la contraseña la puso opencode al arrancar
		t.Error("service.json still has an environment")
	}
	conf := after[codexFile]
	if !strings.Contains(conf, "[mcp_servers.mine]") || !strings.Contains(conf, "goals = true") || strings.Contains(conf, "otel") {
		t.Errorf("Codex config:\n%s", conf)
	}
	if strings.Contains(after[claudeFile], "OTEL") || strings.Contains(after[claudeFile], "hook") {
		t.Errorf("Claude settings:\n%s", after[claudeFile])
	}
}

// command es un programa con el entorno del equipo temporal: nada del de quien lanza el test.
func (r *realMachine) command(ctx context.Context, name string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Dir = r.path("w")
	cmd.Env = []string{
		"PATH=" + os.Getenv("PATH"), "HOME=" + r.home, "FORGE_HOME=" + r.env.ForgeHome,
		"ANTHROPIC_BASE_URL=" + r.model, "ANTHROPIC_API_KEY=k", "DISABLE_AUTOUPDATER=1", "PROBE_KEY=k", "OPENCODE_DISABLE_AUTOUPDATE=1",
		"COPILOT_PROVIDER_BASE_URL=" + r.model + "/v1", "COPILOT_PROVIDER_API_KEY=k", "COPILOT_MODEL=gpt-5.4", "COPILOT_OFFLINE=true",
	}
	return cmd
}

// opencode ejecuta el de verdad, en lugar del de mentira de machine.
func (r *realMachine) opencode(ctx context.Context, env []string, args ...string) ([]byte, error) {
	cmd := r.command(ctx, "opencode", args...)
	cmd.Env = append(cmd.Env, env...)
	out, err := cmd.Output()
	if e, ok := errors.AsType[*exec.ExitError](err); ok {
		err = fmt.Errorf("%w: %s", err, e.Stderr)
	}
	return out, err
}

func (r *realMachine) run(name string, args ...string) {
	r.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	if out, err := r.command(ctx, name, args...).CombinedOutput(); err != nil {
		r.t.Fatalf("%s %s: %v\n%s", name, args[0], err, out)
	}
}

// start lanza un programa que acaba con el test.
func (r *realMachine) start(name string, args ...string) {
	r.t.Helper()
	cmd := r.command(context.Background(), name, args...)
	r.must(cmd.Start())
	r.t.Cleanup(func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	})
}

func (r *realMachine) waitUntil(what string, cond func() bool) {
	r.t.Helper()
	for deadline := time.Now().Add(40 * time.Second); !cond(); time.Sleep(200 * time.Millisecond) {
		if time.Now().After(deadline) {
			r.t.Fatalf("timeout: %s", what)
		}
	}
}

func (r *realMachine) waitPort(port int) {
	r.t.Helper()
	r.waitUntil(fmt.Sprintf("port %d", port), func() bool {
		c, err := net.Dial("tcp4", fmt.Sprintf("127.0.0.1:%d", port))
		if err == nil {
			_ = c.Close()
		}
		return err == nil
	})
}

// arrives espera a que el diario tenga un registro de esa herramienta.
func (r *realMachine) arrives(source string, kind journal.Kind) {
	r.t.Helper()
	r.waitUntil(source+" "+string(kind), func() bool {
		j := journal.NewReader(filepath.Join(r.env.ForgeHome, "telemetry"), nil, time.Time{})
		defer j.Close()
		for j.Next() {
			if l := j.Line(); l.Source == source && l.Kind == kind {
				return true
			}
		}
		return false
	})
}

func portFree(port int) bool {
	l, err := net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", port))
	return err == nil && l.Close() == nil
}

func freePort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = l.Close() }()
	return l.Addr().(*net.TCPAddr).Port
}
