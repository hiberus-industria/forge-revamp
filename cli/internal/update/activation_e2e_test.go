package update

import (
	"compress/gzip"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/config"
	"github.com/hiberus-industria/forge/cli/internal/credentials"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/userenv"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/vscode"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/service"
)

// Aceptación de P4.3b, con todo de verdad: el servicio del sistema, las cuatro herramientas de
// terminal contra el modelo simulado y el CLI publicado, que se actualiza solo porque el
// servidor pide una versión más nueva. Nadie ejecuta ningún comando de forge hasta que llega el
// uso de cada herramienta. Después se desinstala, y se instala de cero con forge setup.
//
// Solo en una máquina desechable, porque usa el home de quien la lanza: CI o contenedor. Con
// FORGE_ACTIVATION_E2E (la carpeta tools/otlp-viability) y, para compilar, FORGE_PUBLISHED_CLI
// (como TestUpdateTwiceUnderTraffic). Con FORGE_ACTIVATION_BIN los binarios se toman de esa
// carpeta: los deja TestActivationBinaries, para una distro de WSL que no tiene Go.
func TestActivationEndToEnd(t *testing.T) {
	suite := os.Getenv("FORGE_ACTIVATION_E2E")
	if suite == "" {
		t.Skip("FORGE_ACTIVATION_E2E is not set")
	}
	m := newActivationMachine(t, suite)
	before := m.configuration()

	m.install("old")
	m.forge("setup", "--yes")
	m.wait("the published daemon", 2*time.Minute, func() bool { return m.beats("0.6.0") > 0 })
	if got := m.read(vscode.SettingsPath(runtime.GOOS, m.home, os.Getenv)); !strings.Contains(got, "copilot-chat.jsonl") {
		t.Fatalf("the published CLI did not configure VS Code: %s", got)
	}
	m.server.require("0.7.0")
	m.wait("the update, on its own", 3*time.Minute, func() bool { return m.beats("0.7.0") > 0 })
	m.wait("the activation", 2*time.Minute, func() bool { return m.setting("last_run_version") == "0.7.0" })
	m.checkActivated()
	m.checkUsage("after the update")
	if out := m.forge("status"); !strings.Contains(out, "codex app-server daemon restart") || !strings.Contains(out, "settings.json") {
		t.Errorf("forge status does not tell what the update did:\n%s", out)
	}
	m.checkVariableAfterLogin()

	m.uninstall(before)

	m.install("new")
	m.forge("setup", "--yes")
	m.checkActivated()
	m.checkUsage("on a clean machine")
	if os.Getenv("FORGE_ACTIVATION_KEEP") == "" { // si no, es para reiniciar el equipo: after-restart.sh
		m.uninstall(before)
	}
}

// TestActivationBinaries deja en FORGE_ACTIVATION_BIN lo que instala TestActivationEndToEnd.
func TestActivationBinaries(t *testing.T) {
	dir := os.Getenv("FORGE_ACTIVATION_BIN")
	if dir == "" || os.Getenv("FORGE_PUBLISHED_CLI") == "" {
		t.Skip("FORGE_ACTIVATION_BIN or FORGE_PUBLISHED_CLI is not set")
	}
	activationBinaries(t, dir)
}

const releaseKey = "release.key"

func activationBinaries(t *testing.T, dir string) {
	t.Helper()
	published := os.Getenv("FORGE_PUBLISHED_CLI")
	if published == "" {
		t.Fatal("FORGE_PUBLISHED_CLI is not set")
	}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	must(t, err)
	key := base64.StdEncoding.EncodeToString(pub)
	forge := "forge" + exeSuffix()
	buildFrom(t, published, "0.6.0", key, filepath.Join(dir, "old", forge), filepath.Join(dir, "old", service.SupervisorName))
	build(t, "0.7.0", key, filepath.Join(dir, "new", forge), filepath.Join(dir, "new", service.SupervisorName))
	must(t, os.WriteFile(filepath.Join(dir, releaseKey), priv, 0o600))
}

// activationMachine es la máquina de verdad, con un servidor de Forge y un modelo de mentira.
type activationMachine struct {
	t                *testing.T
	home, bin, model string
	binaries, work   string
	// calls es donde el modelo apunta cada llamada.
	calls     string
	forgeHome home.Home
	server    *activationServer
}

func newActivationMachine(t *testing.T, suite string) *activationMachine {
	t.Helper()
	user, err := os.UserHomeDir()
	must(t, err)
	m := &activationMachine{t: t, home: user, work: t.TempDir(), forgeHome: home.At(filepath.Join(user, home.DirName)), bin: filepath.Join(user, ".local", "bin")}
	if runtime.GOOS == "windows" {
		m.bin = filepath.Join(os.Getenv("LOCALAPPDATA"), "Programs", "forge")
	}
	if _, err := os.Stat(m.forgeHome.Root()); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("%s exists: this test is only for a throwaway machine", m.forgeHome.Root())
	}
	if m.binaries = os.Getenv("FORGE_ACTIVATION_BIN"); m.binaries == "" {
		m.binaries = t.TempDir()
		activationBinaries(t, m.binaries)
	}
	m.server = newActivationServer(t, m.binaries)

	port := freeTCPPort(t)
	m.model = "http://127.0.0.1:" + strconv.Itoa(port)
	python := "python3"
	if runtime.GOOS == "windows" {
		python = "python"
	}
	m.calls = filepath.Join(m.work, "calls.jsonl")
	model := exec.Command(python, filepath.Join(suite, "model.py"), strconv.Itoa(port), m.calls)
	must(t, model.Start())
	t.Cleanup(func() { _ = model.Process.Kill(); _ = model.Wait() })
	m.wait("the model", time.Minute, func() bool {
		c, err := net.Dial("tcp4", strings.TrimPrefix(m.model, "http://"))
		return err == nil && c.Close() == nil
	})

	// Lo que tiene la persona de sus herramientas.
	m.write(filepath.Join(user, ".claude", "settings.json"), "{\n  \"model\": \"haiku\"\n}\n")
	m.write(filepath.Join(user, ".codex", "config.toml"), "model = \"mock\"\nmodel_provider = \"mock\"\n\n[model_providers.mock]\nname = \"mock\"\nbase_url = \""+m.model+"/v1\"\nenv_key = \"PROBE_KEY\"\nwire_api = \"responses\"\n\n[analytics]\nenabled = false\n")
	m.write(filepath.Join(user, ".config", "opencode", "opencode.json"), `{"provider": {"mock": {"npm": "@ai-sdk/openai-compatible", "name": "mock", "options": {"baseURL": "`+m.model+`/v1", "apiKey": "opencode"}, "models": {"m": {"name": "m", "limit": {"context": 100000, "output": 1000}}}}}}`)
	m.write(vscode.SettingsPath(runtime.GOOS, user, os.Getenv), "{\n    // de la persona\n    \"editor.fontSize\": 14\n}\n")
	t.Cleanup(func() {
		if t.Failed() {
			t.Logf("logs of Forge:\n%s", logsOf(t, m.forgeHome))
			for _, k := range []string{"usage_source", "last_run_version", "activation_report"} {
				t.Logf("%s = %s", k, m.setting(k))
			}
			t.Logf("received: %v", m.server.received())
		}
	})
	return m
}

func freeTCPPort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	must(t, err)
	defer func() { _ = l.Close() }()
	return l.Addr().(*net.TCPAddr).Port
}

func (m *activationMachine) write(p, s string) {
	m.t.Helper()
	must(m.t, os.MkdirAll(filepath.Dir(p), 0o755))
	must(m.t, os.WriteFile(p, []byte(s), 0o600))
}

func (m *activationMachine) read(p string) string {
	b, _ := os.ReadFile(p)
	return string(b)
}

func (m *activationMachine) wait(what string, limit time.Duration, cond func() bool) {
	m.t.Helper()
	for end := time.Now().Add(limit); !cond(); time.Sleep(500 * time.Millisecond) {
		if time.Now().After(end) {
			m.t.Fatalf("timeout: %s", what)
		}
	}
}

// install deja el binario y una sesión iniciada, como el instalador y forge login.
func (m *activationMachine) install(which string) {
	m.t.Helper()
	files, err := os.ReadDir(filepath.Join(m.binaries, which))
	must(m.t, err)
	must(m.t, os.MkdirAll(m.bin, 0o755))
	for _, f := range files {
		must(m.t, os.WriteFile(filepath.Join(m.bin, f.Name()), readBytes(m.t, filepath.Join(m.binaries, which, f.Name())), 0o755))
	}
	must(m.t, os.MkdirAll(m.forgeHome.State(), 0o700))
	must(m.t, os.WriteFile(m.forgeHome.Config(), []byte("server_url = \""+m.server.URL+"\"\n"), 0o644))
	must(m.t, credentials.NewStore(m.forgeHome.Credentials(), m.forgeHome.CredentialsLock()).Save(credentials.Credentials{
		ServerURL: m.server.URL, AccessToken: "token", Expiry: time.Now().Add(24 * time.Hour), Email: "ana@example.com",
	}))
	// Crea la base de datos con las tablas de esa versión, sin arrancar nada.
	status := exec.Command(filepath.Join(m.bin, "forge"+exeSuffix()), "status")
	status.Env = append(os.Environ(), "FORGE_NO_ENSURE=1")
	if out, err := status.CombinedOutput(); err != nil {
		m.t.Fatalf("forge status: %v\n%s", err, out)
	}
	db := m.db()
	defer func() { _ = db.Close() }()
	_, err = db.Exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('device_id', '0193f2a1-7c4e-7b2a-9d3f-5e6a7b8c9d0e'), ('device_server', ?), ('device_owner_email', 'ana@example.com')", m.server.URL)
	must(m.t, err)
}

// db abre state.db sin migrarla: es de la versión instalada.
func (m *activationMachine) db() *sql.DB {
	m.t.Helper()
	db, err := sql.Open("sqlite", "file:"+filepath.ToSlash(m.forgeHome.StateDB())+"?_pragma=busy_timeout(5000)")
	must(m.t, err)
	return db
}

func (m *activationMachine) setting(key string) string {
	db := m.db()
	defer func() { _ = db.Close() }()
	var v string
	_ = db.QueryRow("SELECT value FROM settings WHERE key = ?", key).Scan(&v)
	return v
}

func (m *activationMachine) forge(args ...string) string {
	m.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	out, err := exec.CommandContext(ctx, filepath.Join(m.bin, "forge"+exeSuffix()), args...).CombinedOutput()
	m.t.Logf("forge %s:\n%s", strings.Join(args, " "), out)
	if err != nil {
		m.t.Fatalf("forge %v: %v", args, err)
	}
	return string(out)
}

// beats son los heartbeats de una versión.
func (m *activationMachine) beats(version string) int {
	m.server.mu.Lock()
	defer m.server.mu.Unlock()
	return m.server.beats[version]
}

// checkActivated comprueba lo que queda en el equipo: el servicio, y cada herramienta apuntando
// a Forge y a nada de una versión anterior.
func (m *activationMachine) checkActivated() {
	m.t.Helper()
	out := m.forge("service", "status")
	if !strings.Contains(out, "atiende") || strings.Contains(out, "no atiende") || strings.Contains(out, "✗") {
		m.t.Errorf("service:\n%s", out)
	}
	cfg, err := config.Load(m.forgeHome.Config())
	must(m.t, err)
	url := fmt.Sprintf("http://127.0.0.1:%d", cfg.TelemetryPort(service.IsWSL()))
	for name, p := range map[string]string{
		"Claude Code": filepath.Join(m.home, ".claude", "settings.json"),
		"Codex":       filepath.Join(m.home, ".codex", "config.toml"),
		"opencode":    filepath.Join(m.home, ".config", "opencode", "service.json"),
		"VS Code":     vscode.SettingsPath(runtime.GOOS, m.home, os.Getenv),
	} {
		if s := m.read(p); !strings.Contains(s, url) || strings.Contains(s, "copilot-chat.jsonl") {
			m.t.Errorf("%s is not configured in %s:\n%s", name, p, s)
		}
	}
	for _, kind := range []string{"claude_code", "codex", "copilot_cli", "copilot_vscode", "opencode"} {
		if m.setting("activated_at."+kind) == "" {
			m.t.Errorf("%s: no activation time", kind)
		}
	}
}

// checkUsage usa cada herramienta como si se acabara de abrir y espera su uso en el servidor.
// El de Copilot CLI va con una clave propia: llega como descartado por su canal (D58).
func (m *activationMachine) checkUsage(when string) {
	m.t.Helper()
	was, asked := m.server.received(), m.served()
	variable := m.copilotVariable()
	m.tool(nil, "claude", "-p", "--model", "haiku", "Responde solo: 1")
	m.tool(nil, "codex", "exec", "--skip-git-repo-check", "Responde solo: 1")
	m.tool(nil, "opencode", "service", "start") // lo que hace una ventana
	m.tool(nil, "opencode", "run", "-m", "mock/m", "--title", "x", "Responde solo: 1")
	m.tool([]string{harnesscfg.CopilotFileVar + "=" + variable}, "copilot", "-p", "Responde solo: 1", "--allow-all-tools", "-s", "--no-auto-update")
	kinds := []string{"claude_code", "codex", "copilot_cli", "opencode"}
	end := time.Now().Add(4 * time.Minute)
	for {
		now := m.server.received()
		missing := slices.DeleteFunc(slices.Clone(kinds), func(kind string) bool { return now[kind] > was[kind] })
		if len(missing) == 0 {
			break
		}
		if time.Now().After(end) {
			m.t.Fatalf("%s: no usage from %v; received %v, before %v", when, missing, now, was)
		}
		time.Sleep(time.Second)
	}
	// Una sola vez cada llamada, también tras otra pasada: ya no lee nadie más.
	time.Sleep(65 * time.Second)
	served := m.served()
	for kind, n := range m.server.received() {
		if calls := served[kind] - asked[kind]; n-was[kind] > calls {
			m.t.Errorf("%s: %d uses from %s, which made %d calls", when, n-was[kind], kind, calls)
		}
	}
	m.tool(nil, "opencode", "service", "stop")
}

// served son las llamadas que el modelo ha contestado a cada herramienta.
func (m *activationMachine) served() map[string]int {
	m.t.Helper()
	out := map[string]int{}
	for line := range strings.Lines(m.read(m.calls)) {
		var call struct {
			Key  string `json:"key"`
			Code int    `json:"code"`
		}
		must(m.t, json.Unmarshal([]byte(line), &call))
		if call.Code == http.StatusOK {
			out[call.Key]++
		}
	}
	return out
}

// tool ejecuta una herramienta en una carpeta de la persona.
func (m *activationMachine) tool(env []string, name string, args ...string) {
	m.t.Helper()
	dir := filepath.Join(m.home, "project")
	must(m.t, os.MkdirAll(dir, 0o755))
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Dir = dir
	cmd.WaitDelay = 5 * time.Second // opencode deja su servicio en marcha
	// Cada una con su clave: así se sabe de quién es cada llamada (served).
	cmd.Env = append(os.Environ(),
		"ANTHROPIC_BASE_URL="+m.model, "ANTHROPIC_API_KEY=claude_code", "DISABLE_AUTOUPDATER=1", "PROBE_KEY=codex", "OPENCODE_DISABLE_AUTOUPDATE=1",
		"COPILOT_PROVIDER_BASE_URL="+m.model+"/v1", "COPILOT_PROVIDER_API_KEY=copilot_cli", "COPILOT_MODEL=gpt-5.4", "COPILOT_OFFLINE=true")
	cmd.Env = append(cmd.Env, env...)
	if out, err := cmd.CombinedOutput(); err != nil && !errors.Is(err, exec.ErrWaitDelay) {
		m.t.Fatalf("%s %s: %v\n%s", name, args[0], err, out)
	}
}

// copilotVariable es la que ve un programa que se abre ahora: en Linux y WSL, en un shell de
// login; en macOS, uno que lanza la sesión; en Windows, la de las variables del usuario.
func (m *activationMachine) copilotVariable() string {
	m.t.Helper()
	const name = harnesscfg.CopilotFileVar
	var got string
	switch runtime.GOOS {
	case "windows":
		v, _, err := userenv.New().Get(name)
		must(m.t, err)
		got = v
	case "darwin":
		const label = "forge-viability-env"
		out := filepath.Join(m.work, "variable")
		_ = os.Remove(out)
		must(m.t, exec.Command("launchctl", "submit", "-l", label, "--", "/bin/sh", "-c", `printf %s "$`+name+`" > '`+out+`.new' && mv '`+out+`.new' '`+out+`'; sleep 60`).Run())
		m.wait("a program of the session", 30*time.Second, func() bool { _, err := os.Stat(out); return err == nil })
		_ = exec.Command("launchctl", "remove", label).Run()
		got = m.read(out)
	default:
		cmd := exec.Command("bash", "-lc", `printf %s "$`+name+`"`)
		cmd.Env = []string{"HOME=" + m.home, "PATH=/usr/bin:/bin"}
		b, err := cmd.Output()
		must(m.t, err)
		got = string(b)
	}
	if want := filepath.Join(m.forgeHome.Telemetry(), harnesscfg.CopilotCLIFile); got != want {
		m.t.Fatalf("%s = %q, want %q", name, got, want)
	}
	return got
}

// checkVariableAfterLogin repite en macOS lo que pasa al iniciar sesión: launchd carga el agente
// que pone la variable en una sesión que no la tiene. En los demás la guardan ficheros o el
// registro, y copilotVariable ya los lee de cero.
func (m *activationMachine) checkVariableAfterLogin() {
	m.t.Helper()
	if runtime.GOOS != "darwin" {
		return
	}
	domain := "gui/" + strconv.Itoa(os.Getuid())
	plist := filepath.Join(m.home, "Library", "LaunchAgents", "com.hiberus.forge.copilot-env.plist")
	must(m.t, exec.Command("launchctl", "unsetenv", harnesscfg.CopilotFileVar).Run())
	_ = exec.Command("launchctl", "bootout", domain, plist).Run() // no está cargado: lo puso esta sesión
	m.wait("the agent loaded", time.Minute, func() bool { return exec.Command("launchctl", "bootstrap", domain, plist).Run() == nil })
	time.Sleep(2 * time.Second)
	m.copilotVariable()
	_ = exec.Command("launchctl", "bootout", domain, plist).Run()
}

// configuration son los ficheros de la persona donde escribe Forge, con su contenido.
func (m *activationMachine) configuration() map[string]string {
	out := map[string]string{}
	files := []string{
		".claude/settings.json", ".codex/config.toml", ".config/opencode/opencode.json", ".config/opencode/plugins/forge/tui.js", ".copilot/hooks/forge.json",
		".profile", ".bash_profile", ".bashrc", ".zshrc", ".config/systemd/user/forge.service", ".config/systemd/user/forge-receiver.socket",
		"Library/LaunchAgents/com.hiberus.forge.plist", "Library/LaunchAgents/com.hiberus.forge.copilot-env.plist",
	}
	for _, f := range files {
		if b, err := os.ReadFile(filepath.Join(m.home, f)); err == nil {
			out[f] = string(b)
		}
	}
	p := vscode.SettingsPath(runtime.GOOS, m.home, os.Getenv)
	out[p] = m.read(p)
	return out
}

func (m *activationMachine) uninstall(before map[string]string) {
	m.t.Helper()
	m.forge("uninstall", "--yes", "--purge")
	if after := m.configuration(); !maps.Equal(after, before) {
		for name := range after {
			if after[name] != before[name] {
				m.t.Errorf("%s after uninstalling:\n%q\nbefore:\n%q", name, after[name], before[name])
			}
		}
		m.t.Fatal("the configuration is not what it was")
	}
	if s := m.read(filepath.Join(m.home, ".config", "opencode", "service.json")); strings.Contains(s, "OTEL") {
		m.t.Errorf("opencode still sends to Forge: %s", s)
	}
	if _, err := os.Stat(m.forgeHome.Root()); !errors.Is(err, fs.ErrNotExist) {
		m.t.Errorf("%s is still there (%v)", m.forgeHome.Root(), err)
	}
	m.server.forget()
}

// activationServer es un servidor de Forge que publica la versión nueva y apunta lo que recibe.
type activationServer struct {
	*httptest.Server
	mu    sync.Mutex
	min   string
	beats map[string]int
	uses  map[string]int
	// seen son los ids de esos usos: uno repetido no cuenta, como en el servidor.
	seen map[string]bool
	// discarded es el último contador de cada herramienta, que es acumulado.
	discarded map[string]int
}

func newActivationServer(t *testing.T, binaries string) *activationServer {
	t.Helper()
	bins := map[string][]byte{}
	files, err := os.ReadDir(filepath.Join(binaries, "new"))
	must(t, err)
	for _, f := range files {
		bins[f.Name()] = readBytes(t, filepath.Join(binaries, "new", f.Name()))
	}
	release := newRelease(t, "0.7.0", ed25519.PrivateKey(readBytes(t, filepath.Join(binaries, releaseKey))), map[string]map[string][]byte{runtime.GOOS + "/" + runtime.GOARCH: bins}).Serve(t)
	s := &activationServer{min: "0.0.1", beats: map[string]int{}, uses: map[string]int{}, seen: map[string]bool{}, discarded: map[string]int{}}
	mux := http.NewServeMux()
	reply := func(w http.ResponseWriter, v any) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(v)
	}
	forward := func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, release.URL+r.URL.Path, http.StatusFound)
	}
	mux.HandleFunc("GET /v1/cli/versions", forward)
	mux.HandleFunc("GET /downloads/", forward)
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { reply(w, map[string]string{"status": "ok"}) })
	mux.HandleFunc("GET /v1/me/credentials/redmine", func(w http.ResponseWriter, _ *http.Request) {
		reply(w, map[string]string{"login": "ana", "last4": "4567"})
	})
	mux.HandleFunc("GET /v1/me/context", func(w http.ResponseWriter, _ *http.Request) { reply(w, map[string]any{}) })
	mux.HandleFunc("GET /v1/ingest/channels", func(w http.ResponseWriter, _ *http.Request) {
		reply(w, map[string]any{"items": []map[string]string{
			{"toolKind": "claude_code", "provider": "anthropic"}, {"toolKind": "codex", "provider": "openai"}, {"toolKind": "opencode", "provider": "*"}, {"toolKind": "copilot_cli", "provider": "github-copilot"},
		}})
	})
	mux.HandleFunc("POST /v1/devices/heartbeat", func(w http.ResponseWriter, r *http.Request) {
		var hb struct {
			CLIVersion        string `json:"cliVersion"`
			DiscardedChannels []struct {
				ToolKind string `json:"toolKind"`
				Count    int    `json:"count"`
			} `json:"discardedChannels"`
		}
		_ = json.NewDecoder(r.Body).Decode(&hb)
		s.mu.Lock()
		defer s.mu.Unlock()
		s.beats[hb.CLIVersion]++
		for _, d := range hb.DiscardedChannels {
			s.discarded[d.ToolKind] = d.Count
		}
		reply(w, map[string]any{"minCliVersion": s.min, "resyncRequests": []any{}})
	})
	mux.HandleFunc("POST /v1/ingest/events", func(w http.ResponseWriter, r *http.Request) {
		var batch struct {
			Events []struct {
				EventID string `json:"eventId"`
				Tool    struct {
					Kind string `json:"kind"`
				} `json:"tool"`
			} `json:"events"`
		}
		z, err := gzip.NewReader(r.Body)
		if err == nil {
			err = json.NewDecoder(io.LimitReader(z, 1<<26)).Decode(&batch)
		}
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		for _, e := range batch.Events {
			if !s.seen[e.EventID] {
				s.seen[e.EventID] = true
				s.uses[e.Tool.Kind]++
			}
		}
		reply(w, map[string]any{"accepted": len(batch.Events), "duplicated": 0, "superseded": 0, "rejected": []any{}})
	})
	s.Server = httptest.NewServer(mux)
	t.Cleanup(s.Close)
	return s
}

// require pide una versión mínima en el siguiente heartbeat.
func (s *activationServer) require(version string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.min = version
}

// received son los usos que ha visto de cada herramienta, también los que descarta el CLI.
func (s *activationServer) received() map[string]int {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := maps.Clone(s.discarded)
	for kind, n := range s.uses {
		out[kind] += n
	}
	return out
}

// forget empieza la cuenta de cero, como el equipo recién instalado.
func (s *activationServer) forget() {
	s.mu.Lock()
	defer s.mu.Unlock()
	clear(s.uses)
	clear(s.seen)
	clear(s.discarded)
}
