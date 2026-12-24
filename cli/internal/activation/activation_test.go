package activation

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/tools"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
	"github.com/hiberus-industria/forge/cli/internal/translate"
)

const (
	claudeFile = ".claude/settings.json"
	codexFile  = ".codex/config.toml"
)

var everyTool = []string{"claude_code", "codex", "copilot_cli", "copilot_vscode", "opencode"}

// machine es el equipo de una persona, en una carpeta temporal, con las cinco herramientas.
type machine struct {
	t   *testing.T
	dir string
	db  *sql.DB
	now time.Time
	// port es lo que contesta el servicio.
	port error
	// opencode: su variable, si está respondiendo y si falla.
	endpoint string
	busy     bool
	broken   error
	runs     int
	// step se llama en cada paso, para cortar ahí.
	step func(what string)
}

func newMachine(t *testing.T, files map[string]string) *machine {
	t.Helper()
	m := &machine{t: t, dir: t.TempDir(), now: time.Date(2026, 12, 24, 9, 0, 0, 0, time.UTC), step: func(string) {}}
	db, err := statedb.Open(context.Background(), filepath.Join(t.TempDir(), "state.db"))
	m.must(err)
	t.Cleanup(func() { _ = db.Close() })
	m.db = db
	for _, d := range []string{".claude", ".codex", ".config/Code/User", ".config/opencode", ".local/bin"} {
		m.must(os.MkdirAll(filepath.Join(m.dir, d), 0o755))
	}
	m.must(os.WriteFile(filepath.Join(m.dir, ".local/bin/copilot"), nil, 0o755))
	for name, s := range files {
		m.must(os.WriteFile(filepath.Join(m.dir, name), []byte(s), 0o600))
	}
	return m
}

// updated es un equipo que viene de un CLI sin telemetría.
func updated(t *testing.T, files map[string]string) *machine {
	t.Helper()
	m := newMachine(t, files)
	m.set("daemon_last_pass_at", "2026-12-24T08:59:00Z")
	return m
}

func (m *machine) must(err error) {
	m.t.Helper()
	if err != nil {
		m.t.Fatal(err)
	}
}

func (m *machine) set(key, value string) {
	m.t.Helper()
	m.must(statedb.Set(context.Background(), m.db, key, value))
}

func (m *machine) read(name string) string {
	b, _ := os.ReadFile(filepath.Join(m.dir, name))
	return string(b)
}

// opencode hace de su binario.
func (m *machine) opencode(_ context.Context, _ []string, args ...string) ([]byte, error) {
	m.runs++
	if m.broken != nil {
		return nil, m.broken
	}
	switch args[0] + " " + args[1] {
	case "service get":
		return []byte(map[string]string{"env": m.endpoint}[args[2]]), nil
	case "service set":
		m.endpoint = args[4]
		m.must(os.WriteFile(filepath.Join(m.dir, ".config/opencode/service.json"), []byte(`{"env": {"`+args[3]+`": "`+args[4]+`"}}`), 0o600))
	case "service status":
		return []byte("http://127.0.0.1:4096"), nil
	case "api session.active":
		return []byte(map[bool]string{true: `{"data":{"ses_1":{}}}`, false: `{"data":{}}`}[m.busy]), nil
	}
	return nil, nil
}

// steppedTool avisa antes y después de cada operación.
type steppedTool struct {
	harnesscfg.Tool
	step func(string)
}

func (s steppedTool) Inspect(ctx context.Context, e harnesscfg.Env) (harnesscfg.Inspection, error) {
	s.step("inspect " + s.Kind())
	return s.Tool.Inspect(ctx, e)
}

func (s steppedTool) Apply(ctx context.Context, e harnesscfg.Env) (harnesscfg.Change, error) {
	s.step("before applying " + s.Kind())
	c, err := s.Tool.Apply(ctx, e)
	s.step("after applying " + s.Kind())
	return c, err
}

func (m *machine) env() harnesscfg.Env {
	return harnesscfg.Env{
		UserHome: m.dir, ForgeHome: filepath.Join(m.dir, "forge"), ForgeExe: filepath.Join(m.dir, ".local/bin/forge"),
		GOOS: "linux", Port: 47318, Root: m.dir,
	}
}

func (m *machine) activation(version string) Activation {
	return Activation{
		DB: m.db, Version: version, Now: func() time.Time { return m.now },
		Service: func(context.Context) error {
			m.step("service")
			return m.port
		},
		Machine: func(context.Context) (harnesscfg.Env, []harnesscfg.Tool, error) {
			var out []harnesscfg.Tool
			for _, t := range tools.All(m.opencode) {
				out = append(out, steppedTool{t, func(what string) { m.step(what) }})
			}
			return m.env(), out, nil
		},
	}
}

func (m *machine) run(version string) (Report, error) {
	return m.activation(version).Run(context.Background())
}

func (m *machine) stage(version string) Stage {
	m.t.Helper()
	s, err := Load(context.Background(), m.db, version)
	m.must(err)
	return s
}

func (m *machine) activatedAt(kind string) string {
	v, _ := statedb.Get(context.Background(), m.db, translate.ActivatedKey(kind))
	return v
}

// configured son las herramientas que envían su uso a Forge.
func (m *machine) configured() []string {
	m.t.Helper()
	busy := m.broken
	m.broken = nil
	defer func() { m.broken = busy }()
	var out []string
	for _, t := range tools.All(m.opencode) {
		if i, err := t.Inspect(context.Background(), m.env()); err == nil && i.State == harnesscfg.Applied {
			out = append(out, t.Kind())
		}
	}
	slices.Sort(out)
	return out
}

func states(r Report) map[string]State {
	out := map[string]State{}
	for _, t := range r.Tools {
		out[t.Kind] = t.State
	}
	return out
}

// Un equipo actualizado: con el puerto cerrado no se toca ninguna herramienta y siguen los
// recolectores; en cuanto atiende, se configuran todas y manda la telemetría.
func TestUpdatedMachine(t *testing.T) {
	m := updated(t, map[string]string{claudeFile: `{"model": "opus"}`})
	if s := m.stage("2.0.0"); !s.Collecting || !s.Pending {
		t.Fatalf("just updated: %+v", s)
	}
	m.port = errors.New("el puerto está ocupado")
	for range 2 {
		if _, err := m.run("2.0.0"); !errors.Is(err, m.port) {
			t.Fatalf("closed port: %v", err)
		}
		if s := m.stage("2.0.0"); !s.Collecting || !s.Pending || len(m.configured()) != 0 || m.read(claudeFile) != `{"model": "opus"}` {
			t.Fatalf("closed port: %+v, configured %v, settings %s", s, m.configured(), m.read(claudeFile))
		}
	}
	if r, err := LoadReport(context.Background(), m.db); err != nil || r.Port != "el puerto está ocupado" {
		t.Errorf("report = %+v, %v", r, err)
	}

	m.port = nil
	r, err := m.run("2.0.0")
	m.must(err)
	if s := m.stage("2.0.0"); s.Collecting || s.Pending || !slices.Equal(m.configured(), everyTool) || r.Port != "" {
		t.Fatalf("open port: %+v, configured %v, report %+v", s, m.configured(), r)
	}
	var restart []string
	for _, x := range r.Tools {
		if x.State != Applied || len(x.Files) == 0 || m.activatedAt(x.Kind) != m.now.Format(time.RFC3339Nano) {
			t.Errorf("%+v, activated %q", x, m.activatedAt(x.Kind))
		}
		if x.Restart {
			restart = append(restart, x.Kind)
		}
	}
	slices.Sort(restart)
	if !slices.Equal(restart, []string{"claude_code", "codex", "copilot_cli", "copilot_vscode"}) {
		t.Errorf("to restart: %v", restart)
	}
	settings := filepath.Join(m.dir, claudeFile)
	if f := r.Tools[0].Files; r.Tools[0].Kind != "claude_code" || f[0] != (File{Path: settings, Backup: settings + ".forge-backup"}) {
		t.Errorf("Claude Code files = %+v", f)
	}
	for _, x := range r.Tools {
		if x.Kind == "codex" && x.Files[0].Backup != "" { // lo ha creado Forge
			t.Errorf("Codex files = %+v", x.Files)
		}
	}
	// La versión siguiente repasa todas, sin contar otra vez lo que no cambia, y lo que contó
	// la anterior sigue ahí hasta que pasan sus días.
	first := m.now
	m.now = m.now.Add(time.Hour)
	if s := m.stage("2.1.0"); s.Collecting || !s.Pending {
		t.Fatalf("updated again: %+v", s)
	}
	r, err = m.run("2.1.0")
	m.must(err)
	for _, x := range r.Tools {
		if !x.At.Equal(first) || x.State != Applied || len(x.Files) == 0 || m.activatedAt(x.Kind) != first.Format(time.RFC3339Nano) {
			t.Errorf("without changes: %+v, activated %q", x, m.activatedAt(x.Kind))
		}
	}
	if n := len(r.News(first.Add(Shown)).Tools); n != len(everyTool) {
		t.Errorf("%d tools told on the last day", n)
	}
	if news := r.News(first.Add(Shown + time.Minute)); len(news.Tools) != 0 {
		t.Errorf("told for too long: %+v", news)
	}
}

type cut struct{ at string }

// Un corte en cualquier punto (el equipo se apaga, matan al daemon) nunca deja el equipo
// contando dos veces ni a medias: ninguna herramienta envía mientras leen los recolectores,
// estos no se retiran sin puerto, y la pasada siguiente termina lo que faltaba.
func TestCutAtEveryStep(t *testing.T) {
	// changed son los ficheros de cada herramienta, con su copia, sin la carpeta de la prueba.
	changed := func(m *machine, r Report) map[string][]string {
		out := map[string][]string{}
		for _, x := range r.Tools {
			for _, f := range x.Files {
				out[x.Kind] = append(out[x.Kind], strings.ReplaceAll(f.Path+" "+f.Backup, m.dir, ""))
			}
			slices.Sort(out[x.Kind])
		}
		return out
	}
	files := map[string]string{claudeFile: `{"model": "opus"}`, ".profile": "export A=1\n"}
	whole := updated(t, files)
	r, err := whole.run("2.0.0")
	whole.must(err)
	want := changed(whole, r)

	steps := 0
	for n := 1; ; n++ {
		m := updated(t, files)
		// De otra instalación, antes de desinstalar: no vale para lo que se activa ahora.
		m.set(translate.ActivatedKey("opencode"), "2026-01-01T00:00:00Z")
		served, count := false, 0
		m.step = func(what string) {
			if count++; count == n {
				panic(cut{what})
			}
			served = served || what == "service"
		}
		at := func() (at string) {
			defer func() {
				if c, ok := recover().(cut); ok {
					at = c.at
				}
			}()
			_, err := m.run("2.0.0")
			m.must(err)
			return ""
		}()
		m.step = func(string) {}
		s, done := m.stage("2.0.0"), m.configured()
		if s.Collecting && len(done) > 0 {
			t.Errorf("cut %s: the collectors go on with %v already sending", at, done)
		}
		if !s.Collecting && !served {
			t.Errorf("cut %s: no source at all", at)
		}
		if at == "" {
			steps = n - 1
			break
		}
		if !s.Pending {
			t.Errorf("cut %s: nobody will finish", at)
		}
		r, err := LoadReport(context.Background(), m.db)
		m.must(err)
		for _, x := range r.News(m.now).Tools {
			if x.State != Applied {
				t.Errorf("cut %s: tells a tool half done: %+v", at, x)
			}
		}
		m.now = m.now.Add(time.Minute)
		r, err = m.run("2.0.0")
		m.must(err)
		if got := changed(m, r); !reflect.DeepEqual(got, want) {
			t.Errorf("after the cut %s: changed %v, want %v", at, got, want)
		}
		if s := m.stage("2.0.0"); s.Collecting || s.Pending || !slices.Equal(m.configured(), everyTool) {
			t.Errorf("after the cut %s: %+v, configured %v", at, s, m.configured())
		}
		for _, x := range r.Tools {
			help, _ := harnesscfg.RestartHelp(x.Kind)
			if x.State != Applied || x.Restart != (help != "") || !strings.HasPrefix(m.activatedAt(x.Kind), "2026-12-24T09:0") {
				t.Errorf("after the cut %s: %+v, activated %q", at, x, m.activatedAt(x.Kind))
			}
		}
	}
	if steps < 1+4*len(everyTool) {
		t.Errorf("only %d steps", steps)
	}
}

// En un equipo nuevo no hay nada que relevar: manda la telemetría desde el principio, y las
// herramientas las activa forge setup.
func TestNewMachine(t *testing.T) {
	ctx := context.Background()
	m := newMachine(t, nil)
	if s := m.stage("2.0.0"); s != (Stage{}) {
		t.Fatalf("new: %+v", s)
	}
	m.must(Adopt(ctx, m.db)) // el daemon, al arrancar
	m.set("daemon_last_pass_at", "2026-12-24T09:00:00Z")
	for _, version := range []string{"2.0.0", "2.0.1"} { // que se actualice tampoco lo activa
		m.must(Adopt(ctx, m.db))
		if s := m.stage(version); s != (Stage{}) || len(m.configured()) != 0 {
			t.Fatalf("%s, with only the session: %+v, configured %v", version, s, m.configured())
		}
	}
	m.must(m.activation("2.0.0").Request(ctx))
	if s := m.stage("2.0.0"); s.Collecting || !s.Pending {
		t.Fatalf("forge setup: %+v", s)
	}
	_, err := m.run("2.0.0")
	m.must(err)
	if s := m.stage("2.0.0"); s != (Stage{}) || !slices.Equal(m.configured(), everyTool) {
		t.Fatalf("activated: %+v, configured %v", s, m.configured())
	}
	if s := m.stage("2.0.1"); !s.Pending {
		t.Fatalf("activated, and updated: %+v", s)
	}

	// Pedirlo antes de que haya corrido ningún daemon tampoco lo confunde con uno anterior.
	m = newMachine(t, nil)
	m.must(m.activation("2.0.0").Request(ctx))
	if s := m.stage("2.0.0"); s.Collecting || !s.Pending {
		t.Fatalf("forge setup first: %+v", s)
	}
}

// Quien dice que no se queda como está, también al actualizarse: nada configurado y, si leían, los
// recolectores. Hasta que lo pide.
func TestDecline(t *testing.T) {
	ctx := context.Background()
	for want, m := range map[Counting]*machine{Nobody: newMachine(t, nil), Collectors: updated(t, nil)} {
		if got, err := m.activation("2.0.0").Decline(ctx); err != nil || got != want {
			t.Errorf("Decline = %v, %v; want %v", got, err, want)
		}
		for _, version := range []string{"2.0.0", "2.1.0"} {
			if s := m.stage(version); s.Pending || s.Collecting != (want == Collectors) || len(m.configured()) != 0 {
				t.Errorf("%v with %s: %+v, configured %v", want, version, s, m.configured())
			}
		}
		m.must(m.activation("2.1.0").Request(ctx))
		if !m.stage("2.1.0").Pending {
			t.Errorf("%v: asked for, and it does not activate", want)
		}
	}

	// En uno ya activado, «Ahora no» no cambia nada: se sigue poniendo al día.
	m := updated(t, nil)
	_, err := m.run("2.0.0")
	m.must(err)
	if got, err := m.activation("2.0.0").Decline(ctx); err != nil || got != Tools {
		t.Errorf("activated: Decline = %v, %v", got, err)
	}
	if now, next := m.stage("2.0.0"), m.stage("2.1.0"); now != (Stage{}) || !next.Pending || next.Collecting {
		t.Errorf("activated: %+v and, with the next version, %+v", now, next)
	}
}

// Lo que cuenta es lo que Forge ha activado, no lo que ha mirado: con herramientas que van a otro
// sitio, esperan o han fallado, «Ahora no» vale como en un equipo sin activar.
func TestDeclineWithNothingActivated(t *testing.T) {
	ctx := context.Background()
	for name, tool := range map[string]fakeTool{
		"other destination": {state: harnesscfg.Inspection{State: harnesscfg.OtherDestination, Where: "x"}},
		"waiting":           {applied: harnesscfg.Change{Deferred: true}},
		"failed":            {applied: harnesscfg.Change{Telemetry: true}},
	} {
		m := updated(t, nil)
		a := m.activation("2.0.0")
		a.Machine = func(context.Context) (harnesscfg.Env, []harnesscfg.Tool, error) {
			return m.env(), []harnesscfg.Tool{&tool}, nil
		}
		_, err := a.Run(ctx)
		m.must(err)
		if got, err := a.Decline(ctx); err != nil || got != Nobody || m.stage("2.0.0").Pending || m.stage("2.1.0").Pending {
			t.Errorf("%s: Decline = %v, %v; stage %+v and, with the next version, %+v", name, got, err, m.stage("2.0.0"), m.stage("2.1.0"))
		}
	}

	// Un corte justo después de configurar una: ya envía, aunque falte apuntarlo.
	m := updated(t, nil)
	m.step = func(what string) {
		if what == "after applying claude_code" {
			panic(cut{what})
		}
	}
	func() {
		defer func() { _ = recover() }()
		_, _ = m.run("2.0.0")
	}()
	m.step = func(string) {}
	if got, err := m.activation("2.0.0").Decline(ctx); err != nil || got != Tools || !slices.Equal(m.configured(), []string{"claude_code"}) || !m.stage("2.0.0").Pending {
		t.Errorf("after a cut: Decline = %v, %v; configured %v, stage %+v", got, err, m.configured(), m.stage("2.0.0"))
	}
}

// Desinstalar no deja nada por activar, en ningún equipo: ni con esta versión ni con la siguiente.
// Quien lee el uso sigue siendo el mismo.
func TestDeactivate(t *testing.T) {
	ctx := context.Background()
	activated := updated(t, nil)
	_, err := activated.run("2.0.0")
	activated.must(err)
	activated.set("other", "1")
	for want, m := range map[Counting]*machine{Tools: activated, Nobody: newMachine(t, nil), Collectors: updated(t, nil)} {
		m.must(Deactivate(ctx, m.db))
		for _, version := range []string{"2.0.0", "2.1.0"} {
			if s := m.stage(version); s.Pending || s.Collecting != (want == Collectors) {
				t.Errorf("%v with %s: %+v", want, version, s)
			}
		}
		if want == Tools {
			want = Nobody
		}
		if got, err := m.activation("2.0.0").Decline(ctx); err != nil || got != want {
			t.Errorf("Decline = %v, %v; want %v", got, err, want)
		}
	}
	r, err := LoadReport(ctx, activated.db)
	if err != nil || len(r.Tools) != 0 {
		t.Errorf("report = %+v, %v", r, err)
	}
	for _, kind := range everyTool {
		if at := activated.activatedAt(kind); at != "" {
			t.Errorf("%s activated %q", kind, at)
		}
	}
	if v, err := statedb.Get(ctx, activated.db, "other"); err != nil || v != "1" {
		t.Errorf("another setting = %q, %v", v, err)
	}
}

// fakeTool es Claude Code, y queda como diga.
type fakeTool struct {
	harnesscfg.Tool
	state   harnesscfg.Inspection
	applied harnesscfg.Change
}

func (*fakeTool) Kind() string { return "claude_code" }
func (*fakeTool) Detect(harnesscfg.Env) harnesscfg.Detection {
	return harnesscfg.Detection{Installed: true}
}

func (f *fakeTool) Inspect(context.Context, harnesscfg.Env) (harnesscfg.Inspection, error) {
	return f.state, nil
}

func (f *fakeTool) Apply(context.Context, harnesscfg.Env) (harnesscfg.Change, error) {
	return f.applied, nil
}

// Lo que Forge no puede configurar: si volver a probar no lo arregla, no lo repite.
func TestToolsThatStayUnconfigured(t *testing.T) {
	for _, tc := range []struct {
		name    string
		tool    fakeTool
		want    Tool
		pending bool
	}{
		{"no program", fakeTool{}, Tool{State: NotFound}, false},
		{"managed", fakeTool{state: harnesscfg.Inspection{State: harnesscfg.Managed, Where: "/etc/x"}}, Tool{State: Managed, Where: "/etc/x"}, false},
		{"does not stay", fakeTool{applied: harnesscfg.Change{Telemetry: true}}, Tool{State: Failed, Error: "su configuración no se queda puesta"}, true},
	} {
		m := updated(t, nil)
		a := m.activation("2.0.0")
		a.Machine = func(context.Context) (harnesscfg.Env, []harnesscfg.Tool, error) {
			return m.env(), []harnesscfg.Tool{&tc.tool}, nil
		}
		r, err := a.Run(context.Background())
		m.must(err)
		tc.want.Kind, tc.want.Version, tc.want.At = "claude_code", "2.0.0", m.now
		if len(r.Tools) != 1 || !reflect.DeepEqual(r.Tools[0], tc.want) || m.stage("2.0.0").Pending != tc.pending || m.activatedAt("claude_code") != "" {
			t.Errorf("%s: %+v, stage %+v", tc.name, r.Tools, m.stage("2.0.0"))
		}
	}
	// opencode sin su programa, que es el caso de verdad.
	m := updated(t, nil)
	a := m.activation("2.0.0")
	a.Machine = func(context.Context) (harnesscfg.Env, []harnesscfg.Tool, error) { return m.env(), tools.All(nil), nil }
	r, err := a.Run(context.Background())
	m.must(err)
	if states(r)["opencode"] != NotFound || m.stage("2.0.0").Pending {
		t.Errorf("opencode without its program: %v, %+v", states(r), m.stage("2.0.0"))
	}
}

// Un informe ilegible se rehace, y uno viejo no cuenta otra vez lo suyo cuando algo cambia.
func TestOldReports(t *testing.T) {
	ctx := context.Background()
	m := updated(t, map[string]string{claudeFile: `{"model": "opus"}`})
	m.set(reportKey, "{")
	r, err := m.run("2.0.0")
	m.must(err)
	if len(r.Tools) != len(everyTool) {
		t.Fatalf("after a broken report: %+v", r)
	}

	m.now = m.now.Add(Shown + time.Minute)
	m.must(os.WriteFile(filepath.Join(m.dir, claudeFile), []byte(`{"model": "opus"}`), 0o600))
	m.must(m.activation("2.0.0").Request(ctx))
	r, err = m.run("2.0.0")
	m.must(err)
	if news := r.News(m.now); len(news.Tools) != 1 || news.Tools[0].Kind != "claude_code" {
		t.Errorf("news = %+v", news)
	}
	for _, x := range r.Tools {
		if x.Kind != "claude_code" && (len(x.Files) != 0 || x.Restart) {
			t.Errorf("tells again what was done long ago: %+v", x)
		}
	}
}

// Una que falla no frena a las demás, y se dice qué hacer. Lo que ya se hizo no se repite:
// la persona puede haberlo quitado.
func TestAToolThatFailsDoesNotStopTheOthers(t *testing.T) {
	const mine = "{\n  // mío\n  \"model\": \"opus\"\n}"
	m := updated(t, map[string]string{claudeFile: mine, codexFile: "[otel]\nexporter = { otlp-http = { endpoint = \"https://otel.secret.example\" } }\n"})
	m.broken = errors.New("exit status 1")
	r, err := m.run("2.0.0")
	m.must(err)
	want := map[string]State{"claude_code": ByHand, "codex": OtherDestination, "copilot_cli": Applied, "copilot_vscode": Applied, "opencode": Failed}
	if !maps.Equal(states(r), want) || !r.Failed() || r.Waiting() {
		t.Fatalf("states = %v", states(r))
	}
	if s := m.stage("2.0.0"); s.Collecting || !s.Pending {
		t.Errorf("stage = %+v", s)
	}
	if m.read(claudeFile) != mine || !strings.Contains(m.read(codexFile), "otel.secret.example") {
		t.Errorf("changed: %s\n%s", m.read(claudeFile), m.read(codexFile))
	}
	for _, x := range r.Tools {
		switch x.Kind {
		case "claude_code":
			if len(x.Fixes) != 1 || !strings.Contains(x.Fixes[0].Help, "Quita los comentarios") || !json.Valid([]byte(x.Fixes[0].Write)) || !strings.Contains(x.Fixes[0].Write, "OTEL_EXPORTER_OTLP_ENDPOINT") {
				t.Errorf("Claude Code: %+v", x)
			}
		case "codex":
			if !strings.HasPrefix(x.Where, "otel.exporter") || x.Restart {
				t.Errorf("Codex: %+v", x)
			}
		}
		if x.State != Applied && m.activatedAt(x.Kind) != "" {
			t.Errorf("%s: activated at %s", x.Kind, m.activatedAt(x.Kind))
		}
	}
	raw, err := statedb.Get(context.Background(), m.db, reportKey)
	if err != nil || strings.Contains(raw, "secret") {
		t.Errorf("the report keeps a setting of the person: %s, %v", raw, err)
	}

	// La persona quita lo de Copilot, y opencode ya va.
	hooks := filepath.Join(m.dir, ".copilot", "hooks")
	m.must(os.RemoveAll(hooks))
	m.broken = nil
	r, err = m.run("2.0.0")
	m.must(err)
	if _, err := os.Stat(hooks); !errors.Is(err, fs.ErrNotExist) {
		t.Error("configured again what was done")
	}
	if s := m.stage("2.0.0"); s.Pending || states(r)["opencode"] != Applied {
		t.Errorf("stage = %+v, states %v", s, states(r))
	}
	// forge doctor --fix las revisa todas.
	m.must(m.activation("2.0.0").Request(context.Background()))
	_, err = m.run("2.0.0")
	m.must(err)
	if _, err := os.Stat(hooks); err != nil {
		t.Error("forge doctor --fix did not repair the hooks")
	}
}

// Mientras opencode responde no se le toca: se activa en otra pasada, y su hora es la de
// entonces. De ella sale su línea base.
func TestOpencodeWaitsUntilItIsFree(t *testing.T) {
	m := updated(t, nil)
	m.busy = true
	r, err := m.run("2.0.0")
	m.must(err)
	if s := m.stage("2.0.0"); states(r)["opencode"] != Waiting || !r.Waiting() || r.Failed() || !s.Pending || s.Collecting || m.endpoint != "" || m.activatedAt("opencode") != "" {
		t.Fatalf("answering: %v, %+v, endpoint %q, activated %q", states(r), s, m.endpoint, m.activatedAt("opencode"))
	}
	m.busy = false
	m.now = m.now.Add(20 * time.Minute)
	r, err = m.run("2.0.0")
	m.must(err)
	if s := m.stage("2.0.0"); states(r)["opencode"] != Applied || s.Pending || m.activatedAt("opencode") != m.now.Format(time.RFC3339Nano) {
		t.Fatalf("free: %v, %+v, activated %q", states(r), s, m.activatedAt("opencode"))
	}
	// Con todo hecho no se le pregunta más: su binario tarda en arrancar.
	runs := m.runs
	_, err = m.run("2.0.0")
	m.must(err)
	if m.runs != runs {
		t.Errorf("asked opencode %d times", m.runs-runs)
	}
	// Se pierde ~/forge con la variable puesta: vale la hora de ahora.
	m.must(statedb.Delete(context.Background(), m.db, translate.ActivatedKey("opencode")))
	m.now = m.now.Add(time.Hour)
	_, err = m.run("2.1.0")
	m.must(err)
	if m.activatedAt("opencode") != m.now.Format(time.RFC3339Nano) {
		t.Errorf("activated %q", m.activatedAt("opencode"))
	}
}

// Sin saber de quién es el equipo no se activa nada, ni se retiran los recolectores: un test
// que olvida poner un home no llega a las herramientas de quien lo ejecuta.
func TestNothingIsActivatedWithoutAHome(t *testing.T) {
	m := updated(t, nil)
	a := m.activation("2.0.0")
	a.Machine = func(context.Context) (harnesscfg.Env, []harnesscfg.Tool, error) {
		return harnesscfg.Env{GOOS: "linux", Port: 47318}, tools.All(m.opencode), nil
	}
	if _, err := a.Run(context.Background()); !errors.Is(err, harnesscfg.ErrNoHome) {
		t.Fatalf("Run = %v", err)
	}
	if s := m.stage("2.0.0"); !s.Collecting || !s.Pending || m.runs != 0 {
		t.Errorf("stage = %+v, opencode asked %d times", s, m.runs)
	}
}

// El relevo de daemon no es un fallo del puerto: no se cuenta a la persona.
func TestRelayIsNotReported(t *testing.T) {
	m := updated(t, nil)
	m.port = service.ErrRelay
	if _, err := m.run("2.0.0"); !errors.Is(err, service.ErrRelay) {
		t.Fatalf("Run = %v", err)
	}
	if r, err := LoadReport(context.Background(), m.db); err != nil || r.Port != "" || !m.stage("2.0.0").Pending {
		t.Errorf("report = %+v, %v", r, err)
	}
}

func TestLock(t *testing.T) {
	ctx, h := context.Background(), home.At(t.TempDir())
	if err := os.MkdirAll(h.State(), 0o700); err != nil {
		t.Fatal(err)
	}
	first, err := Lock(ctx, h, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Lock(ctx, h, 0); !errors.Is(err, service.ErrLocked) {
		t.Fatalf("second lock: %v", err)
	}
	time.AfterFunc(50*time.Millisecond, func() { _ = first.Unlock() })
	second, err := Lock(ctx, h, 10*time.Second)
	if err != nil {
		t.Fatalf("waiting: %v", err)
	}
	if err := second.Unlock(); err != nil {
		t.Fatal(err)
	}
}
