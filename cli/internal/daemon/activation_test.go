package daemon

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/metric/noop"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"

	"github.com/hiberus-industria/forge/cli/internal/activation"
	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/fake"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/journal"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/translate"
)

// activator es internal/activation con un servicio y unas herramientas de mentira.
type activator struct {
	activation.Activation
	home home.Home
	port error
	tool *fakeTool
	runs int
	// locking se llama antes de tomar el bloqueo.
	locking func()
}

func (a *activator) Lock(ctx context.Context) (*service.Lock, error) {
	if a.locking != nil {
		a.locking()
	}
	return activation.Lock(ctx, a.home, 0)
}

func (a *activator) Run(ctx context.Context) (activation.Report, error) {
	a.runs++
	return a.Activation.Run(ctx)
}

// fakeTool es una herramienta que se configura sin tocar nada.
type fakeTool struct {
	change  harnesscfg.Change
	err     error
	applied bool
}

func (*fakeTool) Kind() string { return "claude_code" }
func (*fakeTool) Detect(harnesscfg.Env) harnesscfg.Detection {
	return harnesscfg.Detection{Installed: true}
}

func (f *fakeTool) Inspect(context.Context, harnesscfg.Env) (harnesscfg.Inspection, error) {
	if f.applied {
		return harnesscfg.Inspection{State: harnesscfg.Applied}, nil
	}
	return harnesscfg.Inspection{}, nil
}

func (f *fakeTool) Apply(context.Context, harnesscfg.Env) (harnesscfg.Change, error) {
	f.applied = f.err == nil && !f.change.Deferred
	return f.change, f.err
}

func (*fakeTool) Remove(context.Context, harnesscfg.Env) (harnesscfg.Change, error) {
	return harnesscfg.Change{}, nil
}

// updatedMachine es un equipo recién actualizado, con un recolector que saca un uso en cada
// pasada y el diario en dir.
func updatedMachine(t *testing.T, srv *fakeServer) (d *Daemon, a *activator, db *sql.DB, dir string) {
	t.Helper()
	db = legacy(t)
	root := t.TempDir()
	a = &activator{home: home.At(filepath.Join(root, "forge")), tool: &fakeTool{}}
	must(t, a.home.Ensure())
	a.Activation = activation.Activation{
		DB: db, Version: "2.0.0", Now: time.Now,
		Service: func(context.Context) error { return a.port },
		Machine: func(context.Context) (harnesscfg.Env, []harnesscfg.Tool, error) {
			return harnesscfg.Env{UserHome: root, ForgeHome: a.home.Root()}, []harnesscfg.Tool{a.tool}, nil
		},
	}
	c := collecting(db, srv, "2.0.0", fake.NewGenerator("hiberus", 1))
	c.Activation = a
	c.Translators = translate.NewRunner(translate.Config{DB: db, Dir: a.home.Telemetry(), Tools: translate.Tools(nil), Log: c.Log, Env: translate.Machine{UserHome: "/home/ana"}})
	d, err := New(c)
	must(t, err)
	return d, a, db, a.home.Telemetry()
}

// signal deja en el diario una llamada de Claude Code.
func signal(t *testing.T, dir, id string) {
	t.Helper()
	now := time.Now().UTC()
	must(t, journal.NewWriter(dir, "receiver").Append([]journal.Line{
		{Kind: journal.Folder, Source: "claude_code", Name: "SessionStart", Start: now, Attrs: map[string]any{"session": "s", "cwd": "/home/ana/a"}},
		{Kind: journal.Call, Source: "claude_code", Name: "api_request", Start: now, Attrs: map[string]any{
			"session.id": "s", "request_id": id, "event.timestamp": now.Format(time.RFC3339Nano), "model": "m",
			"input_tokens": json.Number("1"), "output_tokens": json.Number("2"),
		}},
	}))
}

// sources son las herramientas de lo enviado desde la última vez.
func (f *fakeServer) sources() string {
	var out []string
	for _, raw := range f.ingested {
		var e struct{ Tool struct{ Kind string } }
		_ = json.Unmarshal(raw, &e)
		out = append(out, e.Tool.Kind)
	}
	f.ingested = nil
	return strings.Join(out, " ")
}

func mapped() []api.Channel {
	return []api.Channel{{ToolKind: fake.Kind, Provider: "*"}, {ToolKind: "claude_code", Provider: "anthropic"}}
}

// Tras actualizarse, siempre hay una fuente y nunca dos: los recolectores mientras el puerto
// no atiende, también en la pasada en que se activa, y después solo el diario.
func TestOneSourceAtATime(t *testing.T) {
	reader := sdkmetric.NewManualReader()
	otel.SetMeterProvider(sdkmetric.NewMeterProvider(sdkmetric.WithReader(reader)))
	t.Cleanup(func() { otel.SetMeterProvider(noop.NewMeterProvider()) })
	ctx, srv := context.Background(), &fakeServer{channels: mapped()}
	d, a, _, dir := updatedMachine(t, srv)
	a.port = errors.New("closed")
	for range 2 {
		must(t, d.Pass(ctx))
		if got := srv.sources(); got != fake.Kind || a.tool.applied {
			t.Fatalf("closed port: sent %q, tool configured %v", got, a.tool.applied)
		}
	}
	if n := len(srv.heartbeats[1].Collectors); n != 1 {
		t.Errorf("%d collectors in the heartbeat", n)
	}
	a.port = nil
	must(t, d.Pass(ctx))
	if got := srv.sources(); got != fake.Kind || !a.tool.applied {
		t.Fatalf("open port: sent %q, tool configured %v", got, a.tool.applied)
	}
	signal(t, dir, "r1")
	runs := a.runs
	for i, want := range []string{"claude_code", ""} {
		must(t, d.Pass(ctx))
		if got := srv.sources(); got != want {
			t.Errorf("pass %d after activating: sent %q, want %q", i+1, got, want)
		}
	}
	if a.runs != runs {
		t.Error("activated again with nothing left to do")
	}
	if n := measured(t, reader)["forge.cli.tools.configured{forge.state=applied,forge.tool=claude_code}"]; n != 1 {
		t.Errorf("configured = %d", n)
	}
	if last := srv.heartbeats[len(srv.heartbeats)-1]; len(last.Collectors) != 0 {
		t.Errorf("collectors that no longer read in the heartbeat: %+v", last.Collectors)
	}
}

// Sin poder leer lo último con los recolectores no se retiran: se perdería.
func TestCollectorsReadBeforeLeaving(t *testing.T) {
	ctx, srv := context.Background(), &fakeServer{channelsErr: errors.New("offline")}
	d, a, _, _ := updatedMachine(t, srv)
	must(t, d.Pass(ctx))
	if a.runs != 0 {
		t.Fatal("activated without reading what was left")
	}
	srv.channels, srv.channelsErr = mapped(), nil
	must(t, d.Pass(ctx))
	if got := srv.sources(); got != fake.Kind || !a.tool.applied {
		t.Errorf("sent %q, tool configured %v", got, a.tool.applied)
	}
}

// flaky es un recolector que falla las primeras veces.
type flaky struct {
	*fake.Generator
	fails int
}

func (f *flaky) Collect(ctx context.Context, e collect.Env, cur collect.Cursor, since time.Time) (collect.Batch, collect.Cursor, error) {
	if f.fails > 0 {
		f.fails--
		return collect.Batch{}, cur, errors.New("database is locked")
	}
	return f.Generator.Collect(ctx, e, cur, since)
}

// Un fallo pasajero retrasa el cambio a la pasada siguiente, y lo que quedaba por leer sale. Uno
// que falla siempre no lo impide, y los fallos solo cuentan si son seguidos.
func TestCollectorsThatFail(t *testing.T) {
	ctx := context.Background()
	start := func(fails int) (*Daemon, *activator, *fakeServer, *flaky) {
		srv := &fakeServer{channels: mapped()}
		d, a, _, _ := updatedMachine(t, srv)
		c := &flaky{Generator: fake.NewGenerator("hiberus", 1), fails: fails}
		d.registry = collect.Registry{c}
		return d, a, srv, c
	}
	d, a, srv, _ := start(1)
	must(t, d.Pass(ctx))
	if got := srv.sources(); got != "" || a.runs != 0 {
		t.Fatalf("failing once: sent %q, activated %d times", got, a.runs)
	}
	must(t, d.Pass(ctx))
	if got := srv.sources(); got != fake.Kind || !a.tool.applied {
		t.Fatalf("the pass after: sent %q, tool configured %v", got, a.tool.applied)
	}

	d, a, _, _ = start(1000)
	for range maxFailedReads - 1 {
		must(t, d.Pass(ctx))
	}
	if a.runs != 0 {
		t.Fatal("activated too soon")
	}
	must(t, d.Pass(ctx))
	if !a.tool.applied {
		t.Error("a collector that always fails keeps the device without telemetry")
	}

	d, a, srv, c := start(maxFailedReads - 1)
	a.port = errors.New("closed")
	for range maxFailedReads {
		must(t, d.Pass(ctx))
	}
	c.fails, a.port, a.runs = 1, nil, 0
	srv.sources()
	must(t, d.Pass(ctx))
	if a.runs != 0 {
		t.Error("old failures count")
	}
}

// Si forge setup activa el equipo justo mientras el daemon espera el bloqueo, sus recolectores ya no
// leen: serían dos fuentes.
func TestForgeSetupGoesFirst(t *testing.T) {
	ctx, srv := context.Background(), &fakeServer{channels: mapped()}
	d, a, db, _ := updatedMachine(t, srv)
	a.locking = func() {
		a.locking = nil
		_, err := a.Activation.Run(ctx)
		must(t, err)
	}
	must(t, d.Pass(ctx))
	if stage, err := activation.Load(ctx, db, "2.0.0"); err != nil || stage != (activation.Stage{}) || !a.tool.applied {
		t.Fatalf("forge setup: %+v, %v", stage, err)
	}
	if got := srv.sources(); got != "" || a.runs != 0 {
		t.Errorf("sent %q, activated %d times", got, a.runs)
	}
}

// Quien dijo que no sigue como estaba: su uso lo leen los recolectores y nadie toca nada, tampoco la
// versión siguiente.
func TestDeclined(t *testing.T) {
	ctx, srv := context.Background(), &fakeServer{channels: mapped()}
	d, a, _, _ := updatedMachine(t, srv)
	_, err := a.Decline(ctx)
	must(t, err)
	for i := range 4 {
		if i == 2 {
			d.version, a.Version = "2.0.1", "2.0.1"
		}
		must(t, d.Pass(ctx))
		if got := srv.sources(); got != fake.Kind {
			t.Errorf("pass %d: sent %q", i+1, got)
		}
	}
	if a.runs != 0 || a.tool.applied {
		t.Errorf("activated %d times, tool configured %v", a.runs, a.tool.applied)
	}
}

// Mientras forge setup configura, el daemon ni lee con los recolectores ni configura.
func TestWaitsForForgeSetup(t *testing.T) {
	ctx, srv := context.Background(), &fakeServer{channels: mapped()}
	d, a, _, _ := updatedMachine(t, srv)
	lock, err := a.Lock(ctx)
	must(t, err)
	must(t, d.Pass(ctx))
	if got := srv.sources(); got != "" || a.runs != 0 {
		t.Fatalf("sent %q, activated %d times", got, a.runs)
	}
	must(t, lock.Unlock())
	must(t, d.Pass(ctx))
	if !a.tool.applied {
		t.Error("the tools are not configured afterwards")
	}
	// Ha soltado el bloqueo.
	if lock, err = a.Lock(ctx); err != nil {
		t.Fatal(err)
	}
	must(t, lock.Unlock())
}

// Una herramienta ocupada se mira en cada pasada; una que falla, cada hora.
func TestRetries(t *testing.T) {
	ctx, srv := context.Background(), &fakeServer{channels: mapped()}
	d, a, _, _ := updatedMachine(t, srv)
	now := time.Now()
	d.SetClock(func() time.Time { return now })
	a.tool.change.Deferred = true
	for range 3 {
		must(t, d.Pass(ctx))
	}
	if a.runs != 3 {
		t.Fatalf("busy: %d runs", a.runs)
	}
	a.tool.change.Deferred, a.tool.err = false, errors.New("disk full")
	for range 3 {
		must(t, d.Pass(ctx))
	}
	if a.runs != 4 {
		t.Fatalf("failing: %d runs", a.runs-3)
	}
	now = now.Add(time.Hour)
	a.tool.err = nil
	for range 3 {
		must(t, d.Pass(ctx))
	}
	if a.runs != 5 || !a.tool.applied {
		t.Fatalf("an hour later: %d runs, configured %v", a.runs-4, a.tool.applied)
	}
}

// Con otro daemon listo, este termina sin hacer nada más.
func TestLeavesThePlace(t *testing.T) {
	srv := &fakeServer{channels: mapped()}
	d, a, _, _ := updatedMachine(t, srv)
	a.port = service.ErrRelay
	if err := d.Run(context.Background(), time.Hour); !errors.Is(err, service.ErrRelay) || a.tool.applied {
		t.Fatalf("Run = %v, configured %v", err, a.tool.applied)
	}
}

// En desarrollo no se activa nada y solo se lee el diario, también en un centro de antes.
func TestDevelopmentOnlyTranslates(t *testing.T) {
	ctx, srv := context.Background(), &fakeServer{channels: mapped()}
	d, _, _, dir := updatedMachine(t, srv)
	d.registry, d.activation = nil, nil
	signal(t, dir, "r1")
	must(t, d.Pass(ctx))
	if got := srv.sources(); got != "claude_code" {
		t.Errorf("sent %q", got)
	}
}
