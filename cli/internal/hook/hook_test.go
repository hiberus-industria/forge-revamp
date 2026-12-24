package hook

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"reflect"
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
	if got := strings.Join(fields, " "); got != "session_id agent_id cwd" {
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
