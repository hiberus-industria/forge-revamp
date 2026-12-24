package receiver

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/metric/noop"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/metric/metricdata"

	"github.com/hiberus-industria/forge/cli/internal/journal"
	"github.com/hiberus-industria/forge/cli/internal/translate/signals"
)

// newTest levanta las rutas sobre un diario temporal.
func newTest(t *testing.T) (srv *httptest.Server, dir string, logs *bytes.Buffer) {
	t.Helper()
	dir, logs = filepath.Join(t.TempDir(), "telemetry"), &bytes.Buffer{}
	m, err := newMetrics()
	must(t, err)
	s := &server{journal: journal.NewWriter(dir, "receiver"), tools: signals.Tools(), id: "abc", log: slog.New(slog.NewTextHandler(logs, nil)), m: m}
	srv = httptest.NewServer(s.handler())
	t.Cleanup(srv.Close)
	return srv, dir, logs
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func post(t *testing.T, url string, body io.Reader, headers ...string) int {
	t.Helper()
	req, err := http.NewRequest(http.MethodPost, url, body)
	must(t, err)
	req.Header.Set("Content-Type", "application/json")
	for i := 0; i < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	res, err := http.DefaultClient.Do(req)
	must(t, err)
	_ = res.Body.Close()
	return res.StatusCode
}

func readJournal(t *testing.T, dir string) []journal.Line {
	t.Helper()
	r := journal.NewReader(dir, nil, time.Time{})
	defer r.Close()
	var out []journal.Line
	for r.Next() {
		out = append(out, r.Line())
	}
	must(t, r.Err())
	if r.Broken() > 0 {
		t.Fatalf("%d broken lines", r.Broken())
	}
	return out
}

func zipped(t *testing.T, b []byte) io.Reader {
	t.Helper()
	var buf bytes.Buffer
	z := gzip.NewWriter(&buf)
	_, err := z.Write(b)
	must(t, err)
	must(t, z.Close())
	return &buf
}

const oneCall = `{"resourceLogs":[{"scopeLogs":[{"logRecords":[{"timeUnixNano":"1798113740000000000","attributes":[
	{"key":"event.name","value":{"stringValue":"api_request"}},{"key":"session.id","value":{"stringValue":"s1"}},{"key":"input_tokens","value":{"intValue":"7"}}]}]}]}]}`

const oneFolder = `{"hook":"SessionStart","session":"s1","cwd":"/home/dev/a","at":"2026-12-24T09:00:00Z","prompt":"SECRETO"}`

// Un aviso de carpeta cuenta como una señal más, y uno que se rechaza no.
func TestFolderNoticesAreMeasured(t *testing.T) {
	reader := sdkmetric.NewManualReader()
	otel.SetMeterProvider(sdkmetric.NewMeterProvider(sdkmetric.WithReader(reader)))
	t.Cleanup(func() { otel.SetMeterProvider(noop.NewMeterProvider()) })
	srv, _, _ := newTest(t)
	if a, b := post(t, srv.URL+"/v1/folder", strings.NewReader(oneFolder)), post(t, srv.URL+"/v1/folder", strings.NewReader("{}")); a != 200 || b != 400 {
		t.Fatalf("status %d and %d", a, b)
	}
	var rm metricdata.ResourceMetrics
	must(t, reader.Collect(context.Background(), &rm))
	got := map[string]int64{}
	for _, m := range rm.ScopeMetrics[0].Metrics {
		if sum, ok := m.Data.(metricdata.Sum[int64]); ok {
			for _, p := range sum.DataPoints {
				got[m.Name+"{"+p.Attributes.Encoded(attribute.DefaultEncoder())+"}"] = p.Value
			}
		}
	}
	want := map[string]int64{
		"forge.cli.signals.received{kind=folder,source=claude_code}":                            1,
		"forge.cli.receiver.requests{http.response.status_code=200,http.route=POST /v1/folder}": 1,
		"forge.cli.receiver.requests{http.response.status_code=400,http.route=POST /v1/folder}": 1,
	}
	if !maps.Equal(got, want) {
		t.Fatalf("metrics = %v", got)
	}
}

func TestRequestsItRejects(t *testing.T) {
	srv, dir, logs := newTest(t)
	big := bytes.Repeat([]byte(" "), maxBody+1)
	for name, tc := range map[string]struct {
		path, body string
		zip        []byte
		headers    []string
		want       int
	}{
		"a web page":             {path: "/v1/logs", body: oneCall, headers: []string{"Origin", "https://example.com"}, want: 403},
		"a sandboxed page":       {path: "/v1/traces", body: oneCall, headers: []string{"Origin", "null"}, want: 403},
		"text from a form":       {path: "/v1/logs", body: oneCall, headers: []string{"Content-Type", "text/plain"}, want: 415},
		"no type":                {path: "/v1/logs", body: oneCall, headers: []string{"Content-Type", ""}, want: 415},
		"protobuf":               {path: "/v1/logs", body: oneCall, headers: []string{"Content-Type", "application/x-protobuf"}, want: 415},
		"metrics in protobuf":    {path: "/v1/metrics", body: "x", headers: []string{"Content-Type", "application/x-protobuf"}, want: 415},
		"metrics from a page":    {path: "/v1/metrics", body: "{}", headers: []string{"Origin", "https://example.com"}, want: 403},
		"unknown compression":    {path: "/v1/logs", body: oneCall, headers: []string{"Content-Encoding", "br"}, want: 415},
		"broken compression":     {path: "/v1/logs", body: oneCall, headers: []string{"Content-Encoding", "gzip"}, want: 400},
		"cut JSON":               {path: "/v1/logs", body: `{"resourceLogs":[{"scopeLogs":[{"logRecords":[{"body":{"stringValue":"SECRETO`, want: 400},
		"JSON of another shape":  {path: "/v1/logs", body: `{"resourceLogs":"SECRETO"}`, want: 400},
		"spans of another shape": {path: "/v1/traces", body: `{"resourceSpans":[{"scopeSpans":[{"spans":[{"name":["SECRETO"]}]}]}]}`, want: 400},
		"not JSON":               {path: "/v1/logs", body: `SECRETO`, want: 400},
		"too big":                {path: "/v1/logs", body: string(big), want: 413},
		"too big inside":         {path: "/v1/logs", zip: big, headers: []string{"Content-Encoding", "gzip"}, want: 413},
		"another path":           {path: "/v1/other", body: oneCall, want: 404},
		"a folder from a page":   {path: "/v1/folder", body: oneFolder, headers: []string{"Origin", "https://example.com"}, want: 403},
		"a folder in a form":     {path: "/v1/folder", body: oneFolder, headers: []string{"Content-Type", "text/plain"}, want: 415},
		"a folder that is empty": {path: "/v1/folder", body: "{}", want: 400},
		"a hook with text":       {path: "/v1/folder", body: strings.Replace(oneFolder, "SessionStart", "UserPromptSubmit", 1), want: 400},
		"a folder in bad JSON":   {path: "/v1/folder", body: oneFolder + "SECRETO", want: 400},
	} {
		t.Run(name, func(t *testing.T) {
			body := io.Reader(strings.NewReader(tc.body))
			if tc.zip != nil {
				body = zipped(t, tc.zip)
			}
			if got := post(t, srv.URL+tc.path, body, tc.headers...); got != tc.want {
				t.Fatalf("status %d, want %d", got, tc.want)
			}
		})
	}
	res, err := http.Get(srv.URL + "/v1/logs")
	must(t, err)
	_ = res.Body.Close()
	if res.StatusCode != http.StatusMethodNotAllowed {
		t.Errorf("GET /v1/logs: %d", res.StatusCode)
	}
	if l := readJournal(t, dir); len(l) != 0 {
		t.Fatalf("a rejected request must leave nothing: %v", l)
	}
	// El cuerpo puede llevar un mensaje entero: tampoco va al log.
	if !strings.Contains(logs.String(), "discarded a request") || strings.Contains(logs.String(), "SECRETO") {
		t.Fatalf("log: %s", logs)
	}
}

func TestRequestsItAccepts(t *testing.T) {
	srv, dir, _ := newTest(t)
	for i, got := range []int{
		post(t, srv.URL+"/v1/logs", strings.NewReader(oneCall)),
		post(t, srv.URL+"/v1/logs", strings.NewReader(oneCall), "Content-Type", "application/json; charset=utf-8"),
		post(t, srv.URL+"/v1/logs", zipped(t, []byte(oneCall)), "Content-Encoding", "gzip"),
		post(t, srv.URL+"/v1/metrics", strings.NewReader("{}")),
		post(t, srv.URL+"/v1/traces", strings.NewReader("{}")),
		post(t, srv.URL+"/v1/folder", strings.NewReader(oneFolder)),
	} {
		if got != http.StatusOK {
			t.Errorf("request %d: %d", i, got)
		}
	}
	lines := readJournal(t, dir)
	if len(lines) != 4 || lines[0].Origin != journal.Port || lines[0].Start.IsZero() {
		t.Fatalf("lines = %+v", lines)
	}
	if f := lines[3]; f.Kind != journal.Folder || f.Source != "claude_code" || f.Origin != journal.Port || len(f.Attrs) != 2 || f.Attrs["cwd"] != "/home/dev/a" {
		t.Fatalf("folder = %+v", f)
	}
}

func TestHealth(t *testing.T) {
	srv, _, _ := newTest(t)
	get := func(origin, host string) (int, Health) {
		req, _ := http.NewRequest(http.MethodGet, srv.URL+"/healthz", nil)
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		req.Host = host // vacío: el de la URL
		res, err := http.DefaultClient.Do(req)
		must(t, err)
		defer func() { _ = res.Body.Close() }()
		var h Health
		_ = json.NewDecoder(res.Body).Decode(&h)
		return res.StatusCode, h
	}
	for _, host := range []string{"", "localhost:47318", "127.0.0.1"} {
		if code, h := get("", host); code != 200 || h != (Health{Forge: "abc", Writable: true}) {
			t.Errorf("health at %q = %d %+v", host, code, h)
		}
	}
	if code, h := get("https://example.com", ""); code != 403 || h.Forge != "" {
		t.Errorf("health for a web page = %d %+v", code, h)
	}
	// Una página cuyo nombre apunta a 127.0.0.1 lee sin mandar Origin.
	for _, host := range []string{"example.com:47318", "127.0.0.1.example.com", "localhost.example.com:47318"} {
		if code, h := get("", host); code != 403 || h.Forge != "" {
			t.Errorf("health for %q = %d %+v", host, code, h)
		}
	}
}

// Sin sitio donde escribir no se contesta 200, y al volver a haberlo, sí. Un fichero
// donde iría la carpeta hace fallar lo mismo que un disco lleno.
func TestNoAnswerWithoutAJournal(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "telemetry")
	must(t, os.WriteFile(dir, nil, 0o600))
	m, err := newMetrics()
	must(t, err)
	s := &server{journal: journal.NewWriter(dir, "receiver"), tools: signals.Tools(), log: slog.New(slog.DiscardHandler), m: m}
	srv := httptest.NewServer(s.handler())
	defer srv.Close()
	health := func() int {
		res, err := http.Get(srv.URL + "/healthz")
		must(t, err)
		_ = res.Body.Close()
		return res.StatusCode
	}
	if p := post(t, srv.URL+"/v1/folder", strings.NewReader(oneFolder)); p != 503 {
		t.Fatalf("folder %d", p)
	}
	if h, p := health(), post(t, srv.URL+"/v1/logs", strings.NewReader(oneCall)); h != 503 || p != 503 {
		t.Fatalf("health %d, post %d", h, p)
	}
	must(t, os.Remove(dir))
	if p := post(t, srv.URL+"/v1/logs", strings.NewReader(oneCall)); p != 200 {
		t.Fatalf("post %d", p)
	}
	s.checkedAt = time.Time{} // la comprobación vale unos segundos
	if h := health(); h != 200 {
		t.Fatalf("health %d", h)
	}
}

// Una señal que rompa el receptor no se repite, y su contenido no va al log.
func TestPanicIsNotRetried(t *testing.T) {
	srv, _, logs := newTest(t)
	h := srv.Config.Handler
	srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Body = &panicking{}
		h.ServeHTTP(w, r)
	})
	if got := post(t, srv.URL+"/v1/logs", strings.NewReader(oneCall)); got != http.StatusBadRequest {
		t.Fatalf("status %d", got)
	}
	if !strings.Contains(logs.String(), "panic while handling") || strings.Contains(logs.String(), "SECRETO") {
		t.Fatalf("log: %s", logs)
	}
}

type panicking struct{ done bool }

func (p *panicking) Read([]byte) (int, error) {
	if p.done {
		return 0, io.EOF
	}
	p.done = true
	panic("SECRETO")
}

func (*panicking) Close() error { return nil }

// Quien envía escribe la petición entera antes de mirar la respuesta: si se rechaza sin
// leerla, se encuentra la conexión cortada. El guardián la repetiría sin fin.
func TestReadsWhatItRejects(t *testing.T) {
	srv, _, _ := newTest(t)
	h := srv.Config.Handler
	var left int64
	srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.ServeHTTP(w, r)
		left, _ = io.Copy(io.Discard, r.Body)
	})
	junk := bytes.Repeat([]byte("x"), 3<<20)
	for name, tc := range map[string]struct {
		path    string
		headers []string
		want    int
	}{
		"a web page":          {"/v1/logs", []string{"Origin", "https://evil.example"}, 403},
		"not JSON":            {"/v1/logs", []string{"Content-Type", "text/plain"}, 415},
		"metrics, not JSON":   {"/v1/metrics", []string{"Content-Type", "text/plain"}, 415},
		"another path":        {"/v1/other", nil, 404},
		"not even compressed": {"/v1/logs", []string{"Content-Encoding", "gzip"}, 400},
	} {
		left = -1
		if got := post(t, srv.URL+tc.path, bytes.NewReader(junk), tc.headers...); got != tc.want || left != 0 {
			t.Errorf("%s: status %d, want %d; %d bytes not read", name, got, tc.want, left)
		}
	}
}

// fixtures son las capturas de las herramientas reales, con los textos cambiados
// por centinelas.
func fixtures(t *testing.T) []string {
	t.Helper()
	all, err := filepath.Glob("../translate/signals/testdata/*/*.jsonl")
	must(t, err)
	if len(all) < 10 {
		t.Fatalf("only %d fixtures", len(all))
	}
	return all
}

// asOTLP pasa un span del fichero de Copilot CLI, con los atributos sueltos, a la
// forma en que llega por el puerto.
func asOTLP(t *testing.T, line []byte) []byte {
	t.Helper()
	d := json.NewDecoder(bytes.NewReader(line))
	d.UseNumber()
	var span map[string]any
	must(t, d.Decode(&span))
	list := func(attrs any) []any {
		var out []any
		for k, v := range attrs.(map[string]any) {
			out = append(out, map[string]any{"key": k, "value": otlpForm(v)})
		}
		return out
	}
	resource := span["resource"].(map[string]any)["attributes"]
	span["attributes"] = list(span["attributes"])
	b, err := json.Marshal(map[string]any{"resourceSpans": []any{map[string]any{
		"resource":   map[string]any{"attributes": list(resource)},
		"scopeSpans": []any{map[string]any{"spans": []any{span}}},
	}}})
	must(t, err)
	return b
}

func otlpForm(v any) map[string]any {
	switch v := v.(type) {
	case string:
		return map[string]any{"stringValue": v}
	case bool:
		return map[string]any{"boolValue": v}
	case json.Number:
		if strings.ContainsAny(v.String(), ".eE") {
			return map[string]any{"doubleValue": v}
		}
		return map[string]any{"intValue": v}
	case []any:
		var values []any
		for _, i := range v {
			values = append(values, otlpForm(i))
		}
		return map[string]any{"arrayValue": map[string]any{"values": values}}
	}
	return map[string]any{}
}

// Ningún texto ni dato personal llega al diario ni al log, venga donde venga: en un
// atributo, en el cuerpo, en el estado, en un evento o en el recurso.
func TestNoTextGetsThrough(t *testing.T) {
	forbidden := []string{"CENTINELA", "@example.com", "00000000-0000-4000-8000-0000000000cc", "general-purpose", "cccccccccccccccc", "127.0.0.1"}
	inFixtures := map[string]bool{}
	srv, dir, logs := newTest(t)
	for _, f := range fixtures(t) {
		data, err := os.ReadFile(f)
		must(t, err)
		for _, s := range forbidden {
			inFixtures[s] = inFixtures[s] || bytes.Contains(data, []byte(s))
		}
		for line := range bytes.Lines(data) {
			var route string
			switch {
			case bytes.HasPrefix(line, []byte(`{"resourceLogs"`)):
				route = "/v1/logs"
			case bytes.HasPrefix(line, []byte(`{"resourceSpans"`)):
				route = "/v1/traces"
			default: // el fichero de una herramienta: en VS Code, los mismos spans van por el puerto
				route, line = "/v1/traces", asOTLP(t, line)
			}
			if got := post(t, srv.URL+route, bytes.NewReader(line)); got != http.StatusOK {
				t.Fatalf("%s: %d", f, got)
			}
		}
	}
	for _, s := range forbidden {
		if !inFixtures[s] {
			t.Errorf("no fixture has %q: the test proves nothing", s)
		}
	}
	kinds := map[string]int{}
	for _, l := range readJournal(t, dir) {
		kinds[l.Source+"/"+string(l.Kind)+"/"+l.Name]++
		// Todo lo que envían hoy las herramientas está en su tabla y con su tipo, salvo
		// los mensajes de quien activó su captura.
		for name := range l.Unknown {
			if !strings.HasSuffix(name, ".messages") && name != "gen_ai.system_instructions" {
				t.Errorf("%s: %s is not in its table", l.Source, name)
			}
		}
	}
	for _, want := range []string{
		"claude_code/call/api_request", "claude_code/work/assistant_response", "claude_code/event/user_prompt",
		"codex/call/response.completed", "codex/work/run_sampling_request", "codex/event/codex.sampling", "codex/event/codex.compaction",
		"copilot/call/chat", "copilot/work/invoke_agent",
		"opencode/call/SessionStep.attempt", "opencode/work/LLM.compile", "opencode/event/SessionCompaction.compact", "opencode/event/SessionCompaction.background",
	} {
		if kinds[want] == 0 {
			t.Errorf("no %s in the journal: %v", want, kinds)
		}
	}
	files, err := filepath.Glob(filepath.Join(dir, "*"))
	must(t, err)
	written := logs.Bytes()
	for _, f := range files {
		b, err := os.ReadFile(f)
		must(t, err)
		written = append(written, b...)
	}
	for _, s := range forbidden {
		if i := bytes.Index(written, []byte(s)); i >= 0 {
			t.Errorf("%q got through: …%s…", s, written[max(0, i-200):i+len(s)])
		}
	}
}

// Los números llegan como número o como texto, según la herramienta.
func TestDecodesBothFormsOfAnInteger(t *testing.T) {
	const body = `{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"x"}}]},"scopeSpans":[{"spans":[
		{"name":"chat m","traceId":"AB","spanId":"01","startTimeUnixNano":%s,"endTimeUnixNano":"1798113740000000002","status":{"code":2,"message":"no"},"attributes":[
		{"key":"i","value":{"intValue":%s}},{"key":"d","value":{"doubleValue":1.5}},{"key":"nan","value":{"doubleValue":"NaN"}},{"key":"b","value":{"boolValue":true}},
		{"key":"a","value":{"arrayValue":{"values":[{"stringValue":"v"}]}}},{"key":"o","value":{"kvlistValue":{"values":[]}}},{"key":"e"}]}]}]}]}`
	for _, form := range [][]any{{"1798113740000000001", "7"}, {`"1798113740000000001"`, `"7"`}} {
		raws, err := decodeTraces(fmt.Appendf(nil, body, form...))
		must(t, err)
		r := raws[0]
		if r.Start.UnixNano() != 1798113740000000001 || r.End.Sub(r.Start) != 1 || r.Res["service.name"] != "x" {
			t.Fatalf("raw = %+v", r)
		}
		if r.Attrs["i"] != json.Number("7") || r.Attrs["d"] != json.Number("1.5") || r.Attrs["b"] != true || !slices.Equal(r.Attrs["a"].([]any), []any{"v"}) || r.Attrs["o"] != nil || r.Attrs["e"] != nil {
			t.Fatalf("attrs = %#v", r.Attrs)
		}
	}
	// Un log sin hora toma la de cuando se vio.
	raws, err := decodeLogs([]byte(`{"resourceLogs":[{"scopeLogs":[{"logRecords":[{"timeUnixNano":"0","observedTimeUnixNano":"5","body":null}]}]}]}`))
	must(t, err)
	if raws[0].Start.UnixNano() != 5 {
		t.Fatalf("start = %v", raws[0].Start)
	}
}

func FuzzDecode(f *testing.F) {
	f.Add([]byte(oneCall))
	f.Add([]byte(`{"resourceSpans":[{"scopeSpans":[{"spans":[{"attributes":[{"key":"k","value":{"arrayValue":{"values":[{}]}}}]}]}]}]}`))
	f.Fuzz(func(t *testing.T, b []byte) {
		for _, decode := range []func([]byte) ([]signals.Raw, error){decodeLogs, decodeTraces} {
			raws, err := decode(b)
			if err != nil {
				continue
			}
			for _, r := range raws {
				if l, ok := signals.Filter(signals.Tools(), r); ok {
					if _, err := json.Marshal(l); err != nil {
						t.Fatalf("a line that cannot be written: %v", err)
					}
				}
			}
		}
	})
}
