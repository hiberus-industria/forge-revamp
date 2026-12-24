package translate

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/journal"
)

// copilotLog es el fichero de Copilot CLI, con un lector sobre él.
type copilotLog struct {
	t *testing.T
	h *harness
	f *copilotFile
	// now es la hora del lector. La del fichero es la de verdad: no le importa.
	now time.Time
}

func newCopilotLog(t *testing.T) *copilotLog {
	t.Helper()
	h := newHarness(t)
	must(t, os.MkdirAll(h.dir, 0o755))
	l := &copilotLog{t: t, h: h, f: newCopilotFile(Env{DB: h.db, Journal: journal.NewWriter(h.dir, daemonProcess), Dir: h.dir}, copilotIdle), now: noon}
	l.f.now = func() time.Time { return l.now }
	return l
}

func (l *copilotLog) write(text string) {
	l.t.Helper()
	f, err := os.OpenFile(l.f.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	must(l.t, err)
	_, err = f.WriteString(text)
	must(l.t, err)
	must(l.t, f.Close())
}

func (l *copilotLog) read() {
	l.t.Helper()
	must(l.t, l.f.read(context.Background()))
}

// quiet deja pasar lo que se espera para vaciarlo.
func (l *copilotLog) quiet() { l.now = l.now.Add(copilotIdle) }

func (l *copilotLog) size() int64 {
	l.t.Helper()
	info, err := os.Stat(l.f.path)
	must(l.t, err)
	return info.Size()
}

// spans son los que han llegado al diario, en orden.
func (l *copilotLog) spans() string {
	l.t.Helper()
	var out []string
	for _, line := range journalLines(l.t, l.h.dir) {
		out = append(out, line.Span)
	}
	return strings.Join(out, " ")
}

func journalLines(t *testing.T, dir string) (out []journal.Line) {
	t.Helper()
	r := journal.NewReader(dir, nil, time.Time{})
	defer r.Close()
	for r.Next() {
		out = append(out, r.Line())
	}
	must(t, r.Err())
	return out
}

// spanLine es una línea como las de Copilot CLI. Todas miden lo mismo.
func spanLine(id int) string {
	return fmt.Sprintf(`{"type":"span","traceId":"aa","spanId":"%04x","name":"chat m","startTime":[1798113840,1],"endTime":[1798113844,236982725],`+
		`"attributes":{"gen_ai.operation.name":"chat","gen_ai.conversation.id":"c"},"resource":{"attributes":{"service.name":"github-copilot"}}}`+"\n", id)
}

// metricLine es una métrica: de Copilot CLI, que escribe 14 por minuto con la sesión abierta
// y quieta, o de la extensión de VS Code, cada 10 s.
func metricLine(id int) string {
	if id%2 == 0 {
		return fmt.Sprintf(`{"resource":{"attributes":{"service.name":"copilot-chat"}},"scopeMetrics":[{"metrics":[{"value":%d}]}]}`+"\n", id)
	}
	return fmt.Sprintf(`{"type":"metric","name":"gen_ai.client.operation.duration","dataPoints":[{"value":%d}],"resource":{"attributes":{"service.name":"github-copilot"}}}`+"\n", id)
}

// Un fichero real, con la captura de contenido activada: al diario llega lo mismo que por el
// puerto, y ningún texto.
func TestCopilotFileIsFiltered(t *testing.T) {
	files, err := filepath.Glob(filepath.Join("signals", "testdata", "copilot", "*.jsonl"))
	must(t, err)
	if len(files) < 5 {
		t.Fatalf("only %d captures", len(files))
	}
	calls := 0
	for _, name := range files {
		l := newCopilotLog(t)
		raw, err := os.ReadFile(name)
		must(t, err)
		l.write(string(raw))
		l.read()
		for _, line := range journalLines(t, l.h.dir) {
			if line.Source != copilotSource || line.Origin != journal.File || line.Start.Year() != 2026 || line.End.Before(line.Start) || line.Trace == "" || line.Span == "" {
				t.Errorf("%s: %+v", name, line)
			}
			if line.Kind == journal.Call {
				calls++
				if line.Parent == "" && line.Attrs["github.copilot.request.type"] != "compaction" || len(line.Unknown) != 0 {
					t.Errorf("%s: %+v", name, line)
				}
			}
			b, err := json.Marshal(line)
			must(t, err)
			for _, text := range []string{"CENTINELA", "127.0.0.1", "/home/", "@"} {
				if strings.Contains(string(b), text) {
					t.Errorf("%s: %s in %s", name, text, b)
				}
			}
		}
	}
	if calls < 10 {
		t.Errorf("only %d calls", calls)
	}
}

// La extensión de VS Code escribe con otra forma, junto a sus logs y sus métricas. No es una
// captura: sale de su código (docs/research/harness-probes.md).
func TestCopilotFileOfTheExtension(t *testing.T) {
	const chat = `{"traceId":"AB","spanId":"01","traceFlags":1,"isRemote":false,"parentSpanContext":{"traceId":"ab","spanId":"02"},"name":"chat gpt-x","kind":2,` +
		`"startTime":[1798113840,0],"endTime":[1798113844,5],"duration":[4,5],"ended":true,"attributes":{"gen_ai.operation.name":"chat","gen_ai.conversation.id":"c",` +
		`"gen_ai.agent.name":"retry-server-error-tool/runSubagent-revisor-de-ana","copilot_chat.copilot_usage_nano_aiu":54614700,"copilot_chat.user_request":"CENTINELA"},` +
		`"status":{"code":0},"events":[],"links":[],"resource":{"attributes":{"service.name":"copilot-chat","service.version":"0.79.0"}},"droppedAttributesCount":0}`
	l := newCopilotLog(t)
	l.write(`{"attributes":{"user":"CENTINELA"},"hrTime":[1798113840,0],"body":"CENTINELA"}` + "\n" + chat + "\n" + `{"resource":{},"scopeMetrics":[{"metrics":[]}]}` + "\n\n")
	l.read()
	got := journalLines(t, l.h.dir)
	if len(got) != 1 {
		t.Fatalf("%d lines", len(got))
	}
	got[0].At = time.Time{}
	want := journal.Line{Kind: journal.Call, Source: copilotSource, Origin: journal.File, Name: "chat", Trace: "ab", Span: "01", Parent: "02",
		Start: time.Unix(1798113840, 0).UTC(), End: time.Unix(1798113844, 5).UTC(), Res: map[string]any{"service.name": "copilot-chat", "service.version": "0.79.0"},
		Attrs: map[string]any{"gen_ai.conversation.id": "c", "gen_ai.agent.name": "tool/runSubagent", "copilot_chat.copilot_usage_nano_aiu": number("54614700")}}
	if !reflect.DeepEqual(got[0], want) {
		t.Fatalf("got  %+v\nwant %+v", got[0], want)
	}
}

func TestCopilotFileIsReadByPosition(t *testing.T) {
	l := newCopilotLog(t)
	l.read() // aún no existe
	l.write(spanLine(1) + spanLine(2) + spanLine(3)[:40])
	l.read()
	l.read()
	if got := l.spans(); got != "0001 0002" {
		t.Fatalf("spans = %s", got)
	}
	// La línea a medias se lee cuando está entera, y mientras se escribe el fichero no se vacía,
	// aunque lo anterior sea viejo.
	l.quiet()
	l.write(spanLine(3)[40:80])
	l.read()
	l.write(spanLine(3)[80:] + spanLine(4))
	l.read()
	if got := l.spans(); got != "0001 0002 0003 0004" {
		t.Fatalf("spans = %s", got)
	}
	// Por lotes, uno por pasada.
	l.f.batch, l.f.budget = 1, -1
	l.write(spanLine(5) + spanLine(6))
	l.f.idle = 0 // tampoco se vacía sin leerlo entero
	l.read()
	if got := l.spans(); got != "0001 0002 0003 0004 0005" || l.size() == 0 {
		t.Fatalf("spans = %s", got)
	}
	l.read()
	if got := l.spans(); got != "0001 0002 0003 0004 0005 0006" || l.size() != 0 {
		t.Fatalf("spans = %s, size %d", got, l.size())
	}
}

// Vaciado por otro, borrado o sustituido, aunque el nuevo sea igual de largo: se lee desde el
// principio.
func TestCopilotFileThatIsNotTheSame(t *testing.T) {
	for name, change := range map[string]func(l *copilotLog){
		"shorter":      func(l *copilotLog) { must(l.t, os.Truncate(l.f.path, 0)); l.write(spanLine(8)) },
		"same length":  func(l *copilotLog) { must(l.t, os.Truncate(l.f.path, 0)); l.write(spanLine(8) + spanLine(9)) },
		"longer":       func(l *copilotLog) { must(l.t, os.Remove(l.f.path)); l.write(spanLine(8) + spanLine(9) + spanLine(10)) },
		"another file": func(l *copilotLog) { must(l.t, os.Rename(l.f.path, l.f.path+".old")); l.read(); l.write(spanLine(8)) },
	} {
		l := newCopilotLog(t)
		l.write(spanLine(1) + spanLine(2))
		l.read()
		change(l)
		l.read()
		if got := l.spans(); !strings.HasPrefix(got, "0001 0002 0008") || strings.Count(got, " ") < 2 || name == "longer" && !strings.HasSuffix(got, "0009 000a") {
			t.Errorf("%s: %s", name, got)
		}
	}
}

// Una línea rota no para las demás ni impide vaciarlo, y se dice cuántas sin repetir nada de
// ellas.
func TestCopilotFileWithBrokenLines(t *testing.T) {
	l := newCopilotLog(t)
	l.write(spanLine(1) + `{"attributes":{"prompt":"CENTINELA` + "\n" + `CENTINELA` + "\n" + `{"traceId":7,"spanId":"CENTINELA"}` + "\n" + spanLine(2))
	err := l.f.read(context.Background())
	if err == nil || strings.Contains(err.Error(), "CENTINELA") || !strings.HasPrefix(err.Error(), "2 lines") {
		t.Fatalf("error = %v", err)
	}
	l.quiet()
	l.read()
	if got := l.spans(); got != "0001 0002" || l.size() != 0 {
		t.Fatalf("spans = %s, size %d", got, l.size())
	}
	// Una hora imposible, que el diario no podría escribir, es una llamada sin hora.
	line := spanLine(4)
	for _, sec := range []string{"1798113844000", "253402300800", "9223372036854775807"} {
		line += strings.Replace(spanLine(5), "[1798113844,", "["+sec+",", 1)
	}
	l.write(line + spanLine(6))
	l.read()
	got := journalLines(t, l.h.dir)[2:]
	if len(got) != 5 || got[4].Span != "0006" {
		t.Fatalf("%d lines", len(got))
	}
	for _, line := range got[1:4] {
		if !line.End.IsZero() || line.Start.IsZero() {
			t.Errorf("start %s, end %s", line.Start, line.End)
		}
	}
}

// A Copilot CLI lo pueden matar a media línea. Si nadie la acaba, no se queda ahí, porque
// puede llevar texto, ni estropea la de la sesión siguiente.
func TestCopilotFileCutHalfway(t *testing.T) {
	for _, before := range []string{"", spanLine(1)} {
		l := newCopilotLog(t)
		l.write(before + strings.Replace(spanLine(2), `"attributes":{`, `"attributes":{"prompt":"CENTINELA`, 1)[:180])
		l.read()
		l.now = l.now.Add(copilotIdle - time.Second)
		if l.read(); l.size() == 0 {
			t.Fatal("emptied too soon")
		}
		l.now = l.now.Add(time.Second)
		err := l.f.read(context.Background())
		if err == nil || !strings.HasPrefix(err.Error(), "1 lines") || strings.Contains(err.Error(), "CENTINELA") || l.size() != 0 {
			t.Fatalf("error = %v, size %d", err, l.size())
		}
		l.read()
		l.write(spanLine(3))
		l.read()
		if got := strings.TrimPrefix(l.spans(), "0001 "); got != "0003" {
			t.Fatalf("spans = %s", got)
		}
	}
}

// Si no se puede leer, porque lo tiene otro, se intenta en la pasada siguiente.
func TestCopilotFileThatCannotBeRead(t *testing.T) {
	l := newCopilotLog(t)
	l.write(spanLine(1))
	unlock := lockFile(t, l.f.path)
	if err := l.f.read(context.Background()); err == nil {
		t.Fatal("no error")
	}
	unlock()
	l.read()
	if got := l.spans(); got != "0001" {
		t.Fatalf("spans = %s", got)
	}
}

func TestCopilotFileIsEmptied(t *testing.T) {
	l := newCopilotLog(t)
	// La sesión lo tiene abierto todo el rato.
	session, err := os.OpenFile(l.f.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	must(t, err)
	defer func() { must(t, session.Close()) }()
	say := func(id int) {
		_, err := session.WriteString(spanLine(id))
		must(t, err)
	}
	say(1)
	l.read()
	if l.size() == 0 {
		t.Fatal("emptied right after a write")
	}
	want := "0001"
	for id := 2; id < 6; id++ {
		l.now = l.now.Add(copilotIdle - time.Second)
		if l.read(); l.size() == 0 {
			t.Fatal("emptied too soon")
		}
		l.now = l.now.Add(time.Second)
		if l.read(); l.size() != 0 {
			t.Fatalf("not emptied: %d bytes", l.size())
		}
		say(id)
		want += fmt.Sprintf(" %04x", id)
		if id == 3 { // también más largo que lo que se vació
			say(0x33)
			want += " 0033"
		}
		l.read()
	}
	if got := l.spans(); got != want {
		t.Fatalf("spans = %s, want %s", got, want)
	}
}

// Con la sesión abierta y quieta, las métricas llegan en todas las pasadas, y se vacía igual.
// Una llamada entre ellas lo retrasa.
func TestCopilotFileIsEmptiedDespiteMetrics(t *testing.T) {
	l := newCopilotLog(t)
	l.write(spanLine(1))
	calls := map[int]string{4: spanLine(2), 8: spanLine(3)}
	var emptied []int
	for pass := range 15 { // cada 30 s
		l.write(calls[pass] + metricLine(pass) + metricLine(pass+1))
		if l.read(); l.size() == 0 {
			emptied = append(emptied, pass)
		}
		l.now = l.now.Add(copilotIdle / 5)
	}
	if want := []int{13, 14}; !slices.Equal(emptied, want) {
		t.Fatalf("emptied in %v, want %v", emptied, want)
	}
	if got := l.spans(); got != "0001 0002 0003" {
		t.Fatalf("spans = %s", got)
	}
}

// La única pérdida aceptada (D187): lo que se escribe entre la última comprobación y el
// vaciado. Lo escrito antes de ella lo impide.
func TestCopilotFileRace(t *testing.T) {
	l := newCopilotLog(t)
	l.write(spanLine(1))
	l.read()
	l.quiet()
	l.f.beforeTruncate = func() { l.write(spanLine(2)) }
	l.read()
	l.f.beforeTruncate = func() { t.Fatal("emptied right after a write") }
	l.write(spanLine(3))
	l.read()
	// Lo escrito después de leer y antes de comprobar.
	l.quiet()
	l.f.now = func() time.Time {
		l.write(spanLine(4))
		return l.now
	}
	l.read()
	l.f.now = func() time.Time { return l.now }
	l.read()
	if got := l.spans(); got != "0001 0003 0004" {
		t.Fatalf("spans = %s", got)
	}
}

// Un corte en cualquier momento repite señales, con la misma clave, pero no pierde ninguna.
func TestCopilotFileCuts(t *testing.T) {
	t.Run("between the journal and the position", func(t *testing.T) {
		l := newCopilotLog(t)
		l.write(spanLine(1))
		l.h.exec("CREATE TRIGGER cut BEFORE INSERT ON cursors BEGIN SELECT RAISE(ABORT, 'cut'); END")
		if err := l.f.read(context.Background()); err == nil {
			t.Fatal("no error")
		}
		l.h.exec("DROP TRIGGER cut")
		l.write(spanLine(2))
		l.read()
		if got := l.spans(); got != "0001 0001 0002" {
			t.Fatalf("spans = %s", got)
		}
	})
	t.Run("after emptying it", func(t *testing.T) {
		l := newCopilotLog(t)
		l.write(spanLine(1))
		l.read()
		l.quiet()
		l.read()
		if l.size() != 0 {
			t.Fatal("not emptied")
		}
		// Lo siguiente ocupa más que lo que se había leído.
		l.write(spanLine(2) + spanLine(3))
		l.read()
		if got := l.spans(); got != "0001 0002 0003" {
			t.Fatalf("spans = %s", got)
		}
	})
}

// Si no se puede vaciar, no se vuelve a leer entero en cada pasada.
func TestCopilotFileThatCannotBeEmptied(t *testing.T) {
	l := newCopilotLog(t)
	l.write(spanLine(1))
	l.read()
	l.quiet()
	var unlock func()
	l.f.now = func() time.Time { // mira la hora entre leerlo y abrirlo para vaciarlo
		unlock = lockFile(t, l.f.path)
		return l.now
	}
	if err := l.f.read(context.Background()); err == nil {
		t.Fatal("no error")
	}
	unlock()
	l.f.now = func() time.Time { return l.now }
	l.write(spanLine(2))
	l.read()
	if got := l.spans(); got != "0001 0002" {
		t.Fatalf("spans = %s", got)
	}
}

// La pasada del ejecutor lee el fichero, y en reposo no escribe nada.
func TestPassReadsTheCopilotFile(t *testing.T) {
	l := newCopilotLog(t)
	line := strings.Replace(spanLine(1), `"gen_ai.conversation.id":"c"`, `"gen_ai.conversation.id":"c","gen_ai.request.model":"m","gen_ai.usage.input_tokens":10,"gen_ai.usage.output_tokens":2`, 1)
	l.write(line)
	l.h.now = time.Unix(1798113844, 0).Add(time.Minute).UTC()
	l.h.receive(copilotNotice("agentStop", "c", l.h.now))
	if r := l.h.pass(copilot)[0]; r.Queued != 1 || r.Calls != 1 || r.LastCall.IsZero() {
		t.Fatalf("report = %+v", r)
	}
	l.h.pass(copilot) // lee sus propios apuntes
	state := func() string {
		return one[string](l.h, "SELECT group_concat(source || updated_at || position || state) FROM cursors")
	}
	before, info := state(), l.size()
	l.h.pass(copilot)
	if after := state(); after != before {
		t.Fatalf("written again:\n%s\n%s", before, after)
	}
	if n := one[int](l.h, "SELECT COUNT(*) FROM cursors WHERE source = 'copilot_file'"); n != 1 {
		t.Fatalf("%d cursors", n)
	}
	// El daemon espera para vaciarlo; la batería elige cuánto.
	if l.size() != info || info == 0 {
		t.Fatalf("size %d, was %d", l.size(), info)
	}
	if l.h.pass(Copilot(0)); l.size() != 0 {
		t.Fatalf("not emptied: %d bytes", l.size())
	}
}
