package hook

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/translate/signals"
)

var at = time.Date(2026, 12, 24, 9, 0, 0, 123, time.UTC)

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// server es un receptor que contesta con answers, una por petición, y guarda lo que
// recibe.
func server(t *testing.T, answers ...int) (port int, got *[]string) {
	t.Helper()
	got = &[]string{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		*got = append(*got, r.Method+" "+r.URL.Path+" "+r.Header.Get("Content-Type")+" "+string(b))
		w.WriteHeader(answers[min(len(*got), len(answers))-1])
	}))
	t.Cleanup(srv.Close)
	return srv.Listener.Addr().(*net.TCPAddr).Port, got
}

// Lo que reciben los hooks de Claude Code, y lo único que sale de ahí.
func TestOnlyTheFolderLeaves(t *testing.T) {
	const common = `"transcript_path":"/home/ana/CENTINELA.jsonl","prompt_id":"CENTINELA",`
	for _, tc := range []struct{ name, in, want string }{
		{"SessionStart", `{"session_id":"s",` + common + `"cwd":"/home/ana/a","hook_event_name":"SessionStart","source":"startup","model":"CENTINELA"}`,
			`{"hook":"SessionStart","session":"s","cwd":"/home/ana/a","at":"2026-12-24T09:00:00.000000123Z"}`},
		{"CwdChanged", `{"session_id":"s",` + common + `"cwd":"/home/ana/a/sub","old_cwd":"/home/ana/a","new_cwd":"/home/ana/a/sub"}`,
			`{"hook":"CwdChanged","session":"s","cwd":"/home/ana/a/sub","at":"2026-12-24T09:00:00.000000123Z"}`},
		{"SubagentStart", `{"session_id":"s",` + common + `"cwd":"C:\\Users\\ana\\wt","agent_id":"x","agent_type":"CENTINELA"}`,
			`{"hook":"SubagentStart","session":"s","agent":"x","cwd":"C:\\Users\\ana\\wt","at":"2026-12-24T09:00:00.000000123Z"}`},
	} {
		n, ok := Read(tc.name, strings.NewReader(tc.in), at)
		if !ok {
			t.Fatalf("%s: not read", tc.name)
		}
		port, got := server(t, 200)
		must(t, Send(context.Background(), port, n))
		if want := "POST /v1/folder application/json " + tc.want; len(*got) != 1 || (*got)[0] != want {
			t.Errorf("got  %v\nwant %s", *got, want)
		}
	}
}

// Lo que recibe Copilot CLI 1.0.124 en sus hooks. El sessionId de un subagente no sale en
// ninguna señal: su sesión es la de quien lo lanzó. Si a ese lo lanzó otro, tampoco es una
// sesión, y vale el aviso de quien los lanzó.
func TestCopilotSubagentsBelongToTheirSession(t *testing.T) {
	input := func(session, extra string) string {
		return `{"sessionId":"` + session + `","timestamp":1798113844663,"cwd":"/home/ana/a","stopReason":"end_turn","stop_hook_active":false,` +
			`"transcriptPath":"/home/ana/.copilot/session-state/CENTINELA-principal/events.jsonl"` + extra + `}`
	}
	for name, tc := range map[string]struct{ hook, in, want string }{
		"answer":          {"agentStop", input("CENTINELA-principal", ""), "CENTINELA-principal"},
		"end":             {"sessionEnd", `{"sessionId":"principal","timestamp":1,"cwd":"/home/ana/a","reason":"complete"}`, "principal"},
		"subagent":        {"agentStop", input("uno", `,"agentId":"uno","agentType":"mi-agente","parentAgentId":"CENTINELA-principal"`), "CENTINELA-principal"},
		"nested subagent": {"agentStop", input("dos", `,"agentId":"dos","agentType":"mi-agente","parentAgentId":"uno"`), ""},
		// El agente Local de VS Code lanza el mismo hook, con la entrada de los de Claude Code
		// (sale de su código, docs/research/harness-probes.md).
		"VS Code, Local": {"agentStop", `{"timestamp":"2026-12-24T09:00:00.000Z","hook_event_name":"Stop","session_id":"principal","transcript_path":"/home/ana/CENTINELA.jsonl","stop_hook_active":false,"cwd":"/home/ana/a"}`, "principal"},
		"no transcript":  {"agentStop", `{"sessionId":"uno","cwd":"/home/ana/a","parentAgentId":"principal"}`, "principal"},
	} {
		n, ok := Read(tc.hook, strings.NewReader(tc.in), at)
		if ok != (tc.want != "") {
			t.Errorf("%s: read = %v", name, ok)
		}
		if want := (signals.Notice{Hook: tc.hook, Session: tc.want, Folder: "/home/ana/a", At: at}); ok && n != want {
			t.Errorf("%s: %+v", name, n)
		}
	}
}

func TestWhatIsNotRead(t *testing.T) {
	const good = `{"session_id":"s","cwd":"/a"}`
	for name, in := range map[string]string{
		// Reciben texto de la persona: están prohibidos.
		"UserPromptSubmit": good, "sessionStart": good, "subagentStop": good, "preCompact": good,
		"Stop": good, "": good,
	} {
		if _, ok := Read(name, strings.NewReader(in), at); ok {
			t.Errorf("read %q", name)
		}
	}
	for _, in := range []string{"", "no es JSON", `{"session_id":"s"`, `{"session_id":"s"}`, `{"cwd":"/a"}`, `{"session_id":7,"cwd":"/a"}`,
		`{"session_id":"` + strings.Repeat("s", 300) + `","cwd":"/a"}`, `{"pad":"` + strings.Repeat(" ", maxInput) + `","session_id":"s","cwd":"/a"}`} {
		if n, ok := Read("SessionStart", strings.NewReader(in), at); ok {
			t.Errorf("read %.40s: %+v", in, n)
		}
	}
	// Ningún campo más: con uno, un texto podría pasar.
	var fields []string
	for i := range reflect.TypeFor[input]().NumField() {
		fields = append(fields, reflect.TypeFor[input]().Field(i).Tag.Get("json"))
	}
	if got := strings.Join(fields, " "); got != "session_id agent_id cwd sessionId parentAgentId transcriptPath" {
		t.Errorf("fields = %s", got)
	}
}

func TestSendRetriesWhileNobodyAnswers(t *testing.T) {
	n := signals.Notice{Hook: "SessionStart", Session: "s", Folder: "/a", At: at}
	port, got := server(t, 503, 503, 200)
	if err := Send(context.Background(), port, n); err != nil || len(*got) != 3 {
		t.Fatalf("%v after %d tries", err, len(*got))
	}
	// Uno que no le vale no se repite.
	port, got = server(t, 400)
	if err := Send(context.Background(), port, n); err == nil || len(*got) != 1 {
		t.Fatalf("%v after %d tries", err, len(*got))
	}
}

// La orden va sin shell: con uno, en un Windows sin Git Bash sería PowerShell, que no la
// entiende.
func TestClaudeCodeHooks(t *testing.T) {
	const exe = `C:\Users\ana\Mis programas\forge.exe`
	raw, err := json.Marshal(ClaudeCode(exe))
	must(t, err)
	var got map[string][]struct {
		Matcher *string
		Hooks   []struct {
			Type, Command string
			Args          []string
			Timeout       int
		}
	}
	must(t, json.Unmarshal(raw, &got))
	if len(got) != 3 {
		t.Fatalf("hooks = %s", raw)
	}
	for _, name := range []string{"SessionStart", "CwdChanged", "SubagentStart"} {
		h := got[name]
		if len(h) != 1 || h[0].Matcher != nil || len(h[0].Hooks) != 1 || h[0].Hooks[0].Type != "command" || h[0].Hooks[0].Timeout != 5 ||
			h[0].Hooks[0].Command != exe || !slices.Equal(h[0].Hooks[0].Args, []string{"hook", name}) {
			t.Errorf("%s = %+v", name, h)
		}
	}
}

// TestMain hace de forge cuando un hook lanza este binario: deja en un fichero lo que recibe.
func TestMain(m *testing.M) {
	if out := os.Getenv("HOOK_TEST_OUT"); out != "" {
		in, err := io.ReadAll(os.Stdin)
		if err == nil {
			err = os.WriteFile(out, append([]byte(strings.Join(os.Args[1:], " ")+" "), in...), 0o600)
		}
		if err != nil {
			os.Exit(1)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}

// La orden de Copilot va al shell de cada sistema. Con él, el binario recibe el aviso
// entero, también desde una carpeta con espacios y comillas y con tildes en lo que lee.
func TestCopilotHooks(t *testing.T) {
	self, err := os.Executable()
	must(t, err)
	exe := filepath.Join(t.TempDir(), "Mis programas de d'Ana y d’Ana $HOME", filepath.Base(self))
	must(t, os.Mkdir(filepath.Dir(exe), 0o755))
	b, err := os.ReadFile(self)
	must(t, err)
	must(t, os.WriteFile(exe, b, 0o755))

	raw, err := json.Marshal(Copilot(exe))
	must(t, err)
	var got struct {
		Version int
		Hooks   map[string][]struct {
			Type, Bash, Powershell string
			TimeoutSec             int
		}
	}
	must(t, json.Unmarshal(raw, &got))
	if got.Version != 1 || len(got.Hooks) != 2 {
		t.Fatalf("hooks = %s", raw)
	}
	const notice = `{"sessionId":"s","cwd":"C:\\Users\\José\\Año"}`
	for _, name := range []string{"agentStop", "sessionEnd"} {
		h := got.Hooks[name]
		if len(h) != 1 || h[0].Type != "command" || h[0].TimeoutSec != 5 {
			t.Fatalf("%s = %+v", name, h)
		}
		cmd := exec.Command("bash", "-c", h[0].Bash)
		if runtime.GOOS == "windows" {
			cmd = exec.Command("powershell.exe", "-NoProfile", "-NoLogo", "-Command", h[0].Powershell)
		}
		out := filepath.Join(t.TempDir(), "out")
		cmd.Env = append(os.Environ(), "HOOK_TEST_OUT="+out)
		cmd.Stdin = strings.NewReader(notice)
		if msg, err := cmd.CombinedOutput(); err != nil || len(msg) > 0 {
			t.Fatalf("%s: %v\n%s", name, err, msg)
		}
		b, err := os.ReadFile(out)
		must(t, err)
		if want := "hook " + name + " " + notice; string(b) != want {
			t.Errorf("%s:\ngot  %q\nwant %q", name, b, want)
		}
	}
	if want := `& 'C:\d''Ana ‘‘’’‚‚‛‛\forge.exe' hook agentStop`; Copilot(`C:\d'Ana ‘’‚‛\forge.exe`)["hooks"].(map[string]any)["agentStop"].([]any)[0].(map[string]any)["powershell"] != want {
		t.Errorf("powershell is not %s", want)
	}
}
