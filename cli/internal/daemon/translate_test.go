package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"maps"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/metric/noop"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/metric/metricdata"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/fake"
	"github.com/hiberus-industria/forge/cli/internal/device"
	"github.com/hiberus-industria/forge/cli/internal/journal"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
	"github.com/hiberus-industria/forge/cli/internal/translate"
)

// Con la telemetría activada, el daemon envía lo que hay en el diario y no ejecuta ningún
// recolector; las relecturas que pide el servidor se hacen sobre el diario.
func TestTranslatesTheJournalInsteadOfCollecting(t *testing.T) {
	reader := sdkmetric.NewManualReader()
	otel.SetMeterProvider(sdkmetric.NewMeterProvider(sdkmetric.WithReader(reader)))
	t.Cleanup(func() { otel.SetMeterProvider(noop.NewMeterProvider()) })
	ctx, dir := context.Background(), t.TempDir()
	db, err := statedb.Open(ctx, filepath.Join(dir, "state.db"))
	must(t, err)
	t.Cleanup(func() { _ = db.Close() })
	must(t, device.Save(ctx, db, device.Registration{ID: deviceID}))
	since := time.Now().AddDate(0, 0, -2).Format(time.DateOnly)
	srv := &fakeServer{
		channels: []api.Channel{{ToolKind: fake.Kind, Provider: "*"}},
		replies: []api.HeartbeatReply{{MinCLIVersion: "0.0.0", ResyncRequests: []api.ResyncRequest{
			{ID: "r-1", ToolKind: "claude_code", Since: since, MinCLIVersion: "1.0.0"}, {ID: "r-2", ToolKind: "kiro", Since: since, MinCLIVersion: "1.0.0"},
		}}},
	}
	journalDir, log := filepath.Join(dir, "telemetry"), slog.New(slog.NewTextHandler(io.Discard, nil))
	d, err := New(Config{
		DB: db, API: srv, Ingester: srv, Policy: collect.DefaultPolicy(), Version: "1.2.3", Log: log,
		Collectors:  collect.Registry{fake.NewGenerator("hiberus", 3)},
		Translators: translate.NewRunner(translate.Config{DB: db, Dir: journalDir, Tools: translate.Tools(nil), Log: log, Env: translate.Machine{UserHome: "/home/ana"}}),
	})
	must(t, err)

	now := time.Now().UTC()
	must(t, journal.NewWriter(journalDir, "receiver").Append([]journal.Line{
		{Kind: journal.Folder, Source: "claude_code", Name: "SessionStart", Start: now, Attrs: map[string]any{"session": "s", "cwd": "/home/ana/a"}},
		{Kind: journal.Call, Source: "claude_code", Name: "api_request", Start: now, Attrs: map[string]any{
			"session.id": "s", "request_id": "r", "event.timestamp": now.Format(time.RFC3339Nano), "model": "m",
			"input_tokens": json.Number("1"), "output_tokens": json.Number("2"),
		}},
	}))
	must(t, d.Pass(ctx))
	discarded := srv.heartbeats[0].DiscardedChannels
	if len(srv.ingested) != 0 || len(discarded) != 1 || discarded[0].ToolKind != "claude_code" {
		t.Fatalf("ingested %d, discarded %+v", len(srv.ingested), discarded)
	}
	// El servidor pide releer porque se acaba de mapear su canal: la lista guardada tiene
	// menos de 15 min, pero para una relectura se vuelve a pedir.
	srv.channels = append(srv.channels, api.Channel{ToolKind: "claude_code", Provider: "anthropic"})
	// Si no se puede pedir, la relectura espera: con la guardada descartaría otra vez el uso y
	// nadie volvería a pedirla.
	srv.channelsErr = errors.New("connection refused")
	must(t, d.Pass(ctx))
	if hb := srv.heartbeats[1]; len(srv.ingested) != 0 || len(hb.ResyncDone) != 0 {
		t.Fatalf("offline: ingested %d, heartbeat %+v", len(srv.ingested), hb)
	}
	srv.channelsErr = nil
	must(t, d.Pass(ctx))
	if len(srv.ingested) != 1 || !strings.Contains(string(srv.ingested[0]), `"path":"~/a"`) {
		t.Fatalf("ingested %s", srv.ingested)
	}
	hb := srv.heartbeats[2]
	if len(hb.ResyncDone) != 1 || hb.ResyncDone[0] != "r-1" || len(hb.DiscardedChannels) != 0 {
		t.Fatalf("heartbeat = %+v", hb)
	}

	// Cada pasada suma en las métricas lo que devuelve el ejecutor.
	const tool = "{forge.tool=claude_code}"
	got := measured(t, reader)
	for name, want := range map[string]int64{
		"forge.cli.events.read" + tool: 1, "forge.cli.events.discarded" + tool: 1, "forge.cli.events.enqueued" + tool: 1, "forge.cli.events.waiting" + tool: 0,
	} {
		if n, ok := got[name]; !ok || n != want {
			t.Errorf("%s = %d, %v; want %d", name, n, ok, want)
		}
	}
	d.m.translated(ctx, translate.Report{Kind: "x", Calls: 1, Queued: 2, Waiting: 3, Missing: 4, Discarded: map[string]int64{"a": 2, "b": 3},
		Malformed: map[string]int{"missing_key": 6}, Unknown: map[string]int{"SECRETO": 3, "otro": 4}})
	got = measured(t, reader)
	maps.DeleteFunc(got, func(name string, _ int64) bool { return !strings.Contains(name, "forge.tool=x") })
	want := map[string]int64{
		"forge.cli.events.read{forge.tool=x}": 1, "forge.cli.events.enqueued{forge.tool=x}": 2, "forge.cli.events.waiting{forge.tool=x}": 3,
		"forge.cli.signals.missing{forge.tool=x}": 4, "forge.cli.events.discarded{forge.tool=x}": 5,
		"forge.cli.events.malformed{forge.reason=missing_key,forge.tool=x}": 6, "forge.cli.signals.unknown_attributes{forge.tool=x}": 7,
	}
	if !maps.Equal(got, want) {
		t.Errorf("metrics = %v\nwant      %v", got, want)
	}
}

// measured son los contadores y medidores enteros, por nombre y atributos.
func measured(t *testing.T, reader sdkmetric.Reader) map[string]int64 {
	t.Helper()
	var rm metricdata.ResourceMetrics
	must(t, reader.Collect(context.Background(), &rm))
	out := map[string]int64{}
	for _, scope := range rm.ScopeMetrics {
		for _, m := range scope.Metrics {
			var points []metricdata.DataPoint[int64]
			switch data := m.Data.(type) {
			case metricdata.Sum[int64]:
				points = data.DataPoints
			case metricdata.Gauge[int64]:
				points = data.DataPoints
			}
			for _, p := range points {
				out[m.Name+"{"+p.Attributes.Encoded(attribute.DefaultEncoder())+"}"] = p.Value
			}
		}
	}
	return out
}
