package daemon

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/codex"
	"github.com/hiberus-industria/forge/cli/internal/collect/copilotvscode"
	"github.com/hiberus-industria/forge/cli/internal/collect/fake"
	"github.com/hiberus-industria/forge/cli/internal/doctor"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

const deviceID = "0193f2a1-7c4e-7b2a-9d3f-5e6a7b8c9d0e"

// fakeServer hace de API: canales, heartbeat e ingesta.
type fakeServer struct {
	channels    []api.Channel
	channelsErr error
	heartbeats  []api.Heartbeat
	ingested    []json.RawMessage
	// replies se devuelven en orden, una por heartbeat.
	replies []api.HeartbeatReply
}

func (f *fakeServer) Channels(context.Context) ([]api.Channel, error) {
	return f.channels, f.channelsErr
}

func (f *fakeServer) SendHeartbeat(_ context.Context, hb api.Heartbeat) (api.HeartbeatReply, error) {
	f.heartbeats = append(f.heartbeats, hb)
	if len(f.replies) > 0 {
		r := f.replies[0]
		f.replies = f.replies[1:]
		return r, nil
	}
	return api.HeartbeatReply{MinCLIVersion: "0.0.0"}, nil
}

func (f *fakeServer) Ingest(_ context.Context, events []json.RawMessage) (api.IngestResult, error) {
	f.ingested = append(f.ingested, events...)
	return api.IngestResult{Accepted: len(events), Rejected: []api.RejectedEvent{}}, nil
}

func setup(t *testing.T, srv *fakeServer, sources ...collect.Collector) (*Daemon, *sql.DB) {
	t.Helper()
	return setupWithEnv(t, srv, collect.Env{}, sources...)
}

func setupWithEnv(t *testing.T, srv *fakeServer, env collect.Env, sources ...collect.Collector) (*Daemon, *sql.DB) {
	t.Helper()
	ctx := context.Background()
	db, err := statedb.Open(ctx, filepath.Join(t.TempDir(), "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := statedb.Set(ctx, db, DeviceIDKey, deviceID); err != nil {
		t.Fatal(err)
	}
	d, err := New(Config{DB: db, API: srv, Ingester: srv, Env: env, Collectors: sources, Policy: collect.DefaultPolicy(), Version: "test",
		Log: slog.New(slog.NewTextHandler(io.Discard, nil))})
	if err != nil {
		t.Fatal(err)
	}
	return d, db
}

// Algunas sondas conservan los consumos pero omiten los finales de turno.
// Envejecer las copias activa el cierre por inactividad del recolector.
func codexEnv(t *testing.T) collect.Env {
	t.Helper()
	home := t.TempDir()
	dest := filepath.Join(home, ".codex", "sessions")
	if err := os.MkdirAll(dest, 0o700); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-time.Hour)
	put := func(name string, b []byte) {
		path := filepath.Join(dest, name)
		if err := os.WriteFile(path, b, 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, old, old); err != nil {
			t.Fatal(err)
		}
	}
	src := filepath.Join("..", "..", "..", "tools", "harness-probe", "testdata", "codex", "sessions")
	entries, err := os.ReadDir(src)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		data, err := os.ReadFile(filepath.Join(src, entry.Name()))
		if err != nil {
			t.Fatal(err)
		}
		put(entry.Name(), data)
		if entry.Name() == "rollout-desktop.jsonl" {
			// Simular un cambio a Copilot sin modificar la cabecera de OpenAI.
			settings := `{"type":"event_msg","payload":{"type":"thread_settings_applied","thread_id":"thread-2","thread_settings":{"model_provider_id":"vscode-proxy"}}}`
			external := bytes.Replace(data, []byte("\n"), []byte("\n"+settings+"\n"), 1)
			external = bytes.ReplaceAll(external, []byte("thread-2"), []byte("other-thread"))
			external = bytes.ReplaceAll(external, []byte("response-"), []byte("external-"))
			put("rollout-external.jsonl", external)
		}
	}
	return collect.Env{UserHome: home}
}

func TestCodexChannel(t *testing.T) {
	// Un servidor anterior solo anuncia ChatGPT. El daemon respeta esa configuración.
	request := api.ResyncRequest{ID: "r-codex", ToolKind: "codex", Since: "2026-12-01", MinCLIVersion: "0.3.0"}
	srv := &fakeServer{
		channels: []api.Channel{{ToolKind: "codex", Provider: "openai"}},
		replies:  []api.HeartbeatReply{{}, {ResyncRequests: []api.ResyncRequest{request}}},
	}
	d, _ := setupWithEnv(t, srv, codexEnv(t), codex.New())
	d.version = "0.3.0"
	d.SetClock(func() time.Time { return time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC) })
	for range 2 {
		if err := d.Pass(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	if len(srv.ingested) != 9 {
		t.Fatalf("sent %d events, want 9", len(srv.ingested))
	}
	hb := srv.heartbeats[0]
	if b := hb.Backfill; b == nil || b.Since != request.Since || b.DoneAt == nil {
		t.Fatalf("backfill = %+v", b)
	}
	if len(hb.Collectors) != 1 || hb.Collectors[0].ToolKind != codex.Kind || !hb.Collectors[0].Detected || hb.Collectors[0].HarnessVersion == nil {
		t.Fatalf("collectors = %+v", hb.Collectors)
	}
	// El servidor prueba la ingesta del mismo evento que sale de la cola.
	example, err := os.ReadFile(filepath.Join("..", "..", "..", "contracts", "examples", "valid", "codex-desktop.json"))
	if err != nil {
		t.Fatal(err)
	}
	var desktop event.UsageEvent
	if err := json.Unmarshal(example, &desktop); err != nil {
		t.Fatal(err)
	}
	found := false
	seen := make(map[string]bool)
	for _, raw := range srv.ingested {
		var e event.UsageEvent
		if err := json.Unmarshal(raw, &e); err != nil {
			t.Fatal(err)
		}
		if e.Provider.Raw != "openai" || e.Tool.Kind != "codex" {
			t.Fatal("unmapped channel sent")
		}
		if seen[e.EventID] {
			t.Fatal("duplicate response")
		}
		seen[e.EventID] = true
		if e.EventID == desktop.EventID {
			found = reflect.DeepEqual(e, desktop)
		}
	}
	if !found {
		t.Fatal("Codex Desktop event does not match the shared example")
	}
	discarded := srv.heartbeats[len(srv.heartbeats)-1].DiscardedChannels
	// Dos del cambio de proveedor y una con escritura de caché en Agent Host.
	want := api.DiscardedChannel{ToolKind: "codex", ProviderRaw: "vscode-proxy", Count: 3}
	if len(discarded) != 1 || discarded[0] != want {
		t.Fatalf("discarded %+v", discarded)
	}

	// La relectura pedida desde Salud debe conservar los identificadores de ingesta.
	must(t, d.Pass(t.Context()))
	if got := srv.heartbeats[2].ResyncDone; len(got) != 1 || got[0] != request.ID {
		t.Fatalf("resyncDone = %v", got)
	}
	if len(srv.ingested) != 18 {
		t.Fatalf("sent %d events after resync, want 18", len(srv.ingested))
	}
	for _, raw := range srv.ingested[9:] {
		delete(seen, eventID(raw))
	}
	if len(seen) != 0 {
		t.Fatalf("missing events after resync: %v", seen)
	}
}

func TestCodexAndCopilotChannelsStaySeparate(t *testing.T) {
	// El nombre del modelo no identifica el canal. Esta llamada sintética
	// de Copilot es independiente del rollout de Codex con el mismo modelo.
	env := codexEnv(t)
	env.ForgeHome = t.TempDir()
	path := copilotvscode.File(env.ForgeHome)
	must(t, os.MkdirAll(filepath.Dir(path), 0o700))
	span := `{"name":"chat","traceId":"trace","spanId":"span","startTime":[1797240601,0],"endTime":[1797240602,0],"attributes":{"gen_ai.response.model":"gpt-6-luna","gen_ai.usage.input_tokens":38981,"gen_ai.usage.output_tokens":5,"copilot_chat.copilot_usage_nano_aiu":100000000,"copilot_chat.chat_session_id":"native"}}`
	must(t, os.WriteFile(path, []byte(span+"\n"), 0o600))
	srv := &fakeServer{channels: []api.Channel{
		{ToolKind: codex.Kind, Provider: "openai"},
		{ToolKind: codex.Kind, Provider: "vscode-proxy"},
		{ToolKind: copilotvscode.Kind, Provider: "*"},
	}}
	d, _ := setupWithEnv(t, srv, env, codex.New(), copilotvscode.New())
	d.SetClock(func() time.Time { return time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC) })
	for range 2 {
		must(t, d.Pass(t.Context()))
	}
	example, err := os.ReadFile(filepath.Join("..", "..", "..", "contracts", "examples", "valid", "codex-copilot.json"))
	must(t, err)
	var proxy event.UsageEvent
	must(t, json.Unmarshal(example, &proxy))
	var found bool
	channels := map[string]int{}
	for _, raw := range srv.ingested {
		var e event.UsageEvent
		must(t, json.Unmarshal(raw, &e))
		channels[e.Tool.Kind+"/"+e.Provider.Raw]++
		if e.Session.ExternalID == proxy.Session.ExternalID {
			found = reflect.DeepEqual(e, proxy)
		}
		if e.Tool.Kind == copilotvscode.Kind && (e.Reported.Credits == nil || *e.Reported.Credits != 0.1) {
			t.Fatal("lost Copilot credits")
		}
	}
	if !found {
		t.Fatal("Codex through Copilot event does not match the shared example")
	}
	if !reflect.DeepEqual(channels, map[string]int{"codex/openai": 9, "codex/vscode-proxy": 3, "copilot_vscode/github-copilot": 1}) {
		t.Fatal(channels)
	}
}

func TestUnmappedChannelIsNotSentAndIsCounted(t *testing.T) {
	srv := &fakeServer{channels: []api.Channel{{ToolKind: fake.Kind, Provider: "hiberus"}}}
	d, _ := setup(t, srv, fake.NewGenerator("hiberus", 2), fake.NewGenerator("personal", 3))
	if err := d.Pass(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(srv.ingested) != 2 {
		t.Fatalf("sent %d events, want 2 (only the mapped channel)", len(srv.ingested))
	}
	for _, raw := range srv.ingested {
		var e struct {
			Provider struct{ Raw string } `json:"provider"`
		}
		_ = json.Unmarshal(raw, &e)
		if e.Provider.Raw != "hiberus" {
			t.Fatalf("sent an unmapped channel: %s", e.Provider.Raw)
		}
	}
	// El contador va en el heartbeat y es acumulado.
	if err := d.Pass(context.Background()); err != nil {
		t.Fatal(err)
	}
	hb := srv.heartbeats[len(srv.heartbeats)-1]
	want := []api.DiscardedChannel{{ToolKind: fake.Kind, ProviderRaw: "personal", Count: 6}}
	if len(hb.DiscardedChannels) != 1 || hb.DiscardedChannels[0] != want[0] {
		t.Fatalf("discarded = %+v, want %+v", hb.DiscardedChannels, want)
	}
	if hb.DeviceID != deviceID || hb.CLIVersion != "test" {
		t.Fatalf("heartbeat = %+v", hb)
	}
}

func TestWildcardChannelAllowsAnyProvider(t *testing.T) {
	srv := &fakeServer{channels: []api.Channel{{ToolKind: fake.Kind, Provider: "*"}}}
	d, _ := setup(t, srv, fake.NewGenerator("lo-que-sea", 2))
	if err := d.Pass(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(srv.ingested) != 2 {
		t.Fatalf("sent %d, want 2", len(srv.ingested))
	}
}

func TestWithoutChannelListNothingIsReadNorDiscarded(t *testing.T) {
	srv := &fakeServer{channelsErr: errors.New("connection refused")}
	src := fake.NewGenerator("hiberus", 2)
	d, db := setup(t, srv, src)
	if err := d.Pass(context.Background()); err != nil {
		t.Fatal(err)
	}
	if src.Count != 2 || len(srv.ingested) != 0 {
		t.Fatalf("sent without a channel list")
	}
	var discarded, pending int
	_ = db.QueryRow("SELECT COUNT(*) FROM discarded_channels").Scan(&discarded)
	_ = db.QueryRow("SELECT COUNT(*) FROM outbox").Scan(&pending)
	if discarded != 0 || pending != 0 {
		t.Fatalf("discarded=%d pending=%d, want nothing read", discarded, pending)
	}
	// Llega la lista: ahora sí se lee y se envía.
	srv.channelsErr = nil
	srv.channels = []api.Channel{{ToolKind: fake.Kind, Provider: "hiberus"}}
	if err := d.Pass(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(srv.ingested) != 2 {
		t.Fatalf("sent %d after the list arrived, want 2", len(srv.ingested))
	}
}

func TestUnregisteredDeviceReadsNothing(t *testing.T) {
	srv := &fakeServer{channels: []api.Channel{{ToolKind: fake.Kind, Provider: "*"}}}
	d, db := setup(t, srv, fake.NewGenerator("x", 1))
	if err := statedb.Delete(context.Background(), db, DeviceIDKey); err != nil {
		t.Fatal(err)
	}
	if err := d.Pass(context.Background()); !errors.Is(err, ErrNotRegistered) {
		t.Fatalf("Pass = %v", err)
	}
	if len(srv.ingested) != 0 || len(srv.heartbeats) != 0 {
		t.Fatal("unregistered device talked to the server")
	}
}

func TestHeartbeatForbiddenBlocksSending(t *testing.T) {
	srv := &forbiddenHeartbeat{fakeServer{channels: []api.Channel{{ToolKind: fake.Kind, Provider: "*"}}}}
	d, db := setup(t, &srv.fakeServer)
	d.api = srv
	if err := d.Pass(context.Background()); err != nil {
		t.Fatal(err)
	}
	b, err := queue.ReadBlocked(context.Background(), db)
	if err != nil || b == nil || b.Reason != queue.BlockedForbidden {
		t.Fatalf("blocked = %+v, %v", b, err)
	}
}

type forbiddenHeartbeat struct{ fakeServer }

func (f *forbiddenHeartbeat) SendHeartbeat(context.Context, api.Heartbeat) (api.HeartbeatReply, error) {
	return api.HeartbeatReply{}, &api.HTTPError{Status: 403}
}

func TestBlockedPassSkipsHeartbeatKeepsQueueAndMarksPass(t *testing.T) {
	ctx := context.Background()
	srv := &fakeServer{channels: []api.Channel{{ToolKind: fake.Kind, Provider: "*"}}}
	d, db := setup(t, srv, fake.NewGenerator("anthropic", 2))
	if err := queue.Block(ctx, db, queue.BlockedSessionExpired, errors.New("invalid_grant"), d.now()); err != nil {
		t.Fatal(err)
	}
	if err := d.Pass(ctx); err != nil {
		t.Fatal(err)
	}
	if len(srv.heartbeats) != 0 || len(srv.ingested) != 0 {
		t.Fatalf("bloqueado no envía: heartbeats=%d ingested=%d", len(srv.heartbeats), len(srv.ingested))
	}
	if s, _ := d.queue.Stats(ctx); s.Pending != 2 {
		t.Fatalf("pendientes = %d, quiero 2", s.Pending)
	}
	if _, err := statedb.Get(ctx, db, LastPassKey); err != nil {
		t.Fatalf("no marcó la pasada: %v", err)
	}
	if _, err := statedb.Get(ctx, db, LastSentKey); !errors.Is(err, statedb.ErrNotFound) {
		t.Fatalf("no envió y marcó envío: %v", err)
	}

	// Tras forge login (Unblock) envía y manda heartbeat.
	if err := queue.Unblock(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err := d.Pass(ctx); err != nil {
		t.Fatal(err)
	}
	if len(srv.ingested) != 4 || len(srv.heartbeats) != 1 {
		t.Fatalf("tras login: ingested=%d heartbeats=%d", len(srv.ingested), len(srv.heartbeats))
	}
	if _, err := statedb.Get(ctx, db, LastSentKey); err != nil {
		t.Fatalf("no marcó el envío: %v", err)
	}
}

func TestHeartbeatReportsCollectorsAndRunsServerResyncs(t *testing.T) {
	dir := t.TempDir()
	harness := filepath.Join(dir, "harness")
	must(t, os.MkdirAll(filepath.Join(harness, "usage"), 0o755))
	must(t, os.WriteFile(filepath.Join(harness, "version"), []byte("1.2.0"), 0o644))
	now := time.Now().UTC()
	// La relectura empieza dos días antes: el uso entra a cualquier hora (a las
	// 00:00:30 UTC, «hace un minuto» era ayer).
	since := now.AddDate(0, 0, -2).Format(time.DateOnly)
	line := `{"type":"usage","id":"m1","session":"s","at":"` + now.Add(-time.Minute).Format(time.RFC3339) + `","provider":"anthropic","model":"m","in":1,"out":1}` + "\n"
	must(t, os.WriteFile(filepath.Join(harness, "usage", "a.jsonl"), []byte(line), 0o644))

	srv := &fakeServer{
		channels: []api.Channel{{ToolKind: fake.FileKind, Provider: "*"}},
		replies: []api.HeartbeatReply{{MinCLIVersion: "0.0.0", ResyncRequests: []api.ResyncRequest{
			{ID: "r-1", ToolKind: fake.FileKind, Since: since, MinCLIVersion: "1.0.0"},
			{ID: "r-new-cli", ToolKind: fake.FileKind, Since: since, MinCLIVersion: "9.0.0"},
			{ID: "r-unknown", ToolKind: "kiro", Since: since, MinCLIVersion: "1.0.0"},
		}}},
	}
	db, err := statedb.Open(context.Background(), filepath.Join(dir, "state.db"))
	must(t, err)
	t.Cleanup(func() { _ = db.Close() })
	must(t, statedb.Set(context.Background(), db, DeviceIDKey, deviceID))
	d, err := New(Config{DB: db, API: srv, Ingester: srv, Collectors: collect.Registry{fake.NewFile(harness)},
		Policy: collect.DefaultPolicy(), Version: "1.2.3", Log: slog.New(slog.NewTextHandler(io.Discard, nil))})
	must(t, err)

	ctx := context.Background()
	must(t, d.Pass(ctx))
	hb := srv.heartbeats[0]
	if len(hb.Collectors) != 1 {
		t.Fatalf("collectors = %+v", hb.Collectors)
	}
	c := hb.Collectors[0]
	if c.ToolKind != fake.FileKind || !c.Detected || c.State != "ok" || *c.HarnessVersion != "1.2.0" ||
		*c.TestedRange.Max != "1.9.9" || c.LastEventAt == nil || c.Since != nil {
		t.Fatalf("collector status = %+v", c)
	}

	// Pasada 2: aplica la relectura r-1 y la confirma. Lo releído se vuelve a
	// enviar con el mismo eventId: el servidor lo deduplica.
	must(t, d.Pass(ctx))
	if got := srv.heartbeats[1].ResyncDone; len(got) != 1 || got[0] != "r-1" {
		t.Fatalf("resyncDone = %v", got)
	}
	if len(srv.ingested) != 2 || eventID(srv.ingested[0]) != eventID(srv.ingested[1]) {
		t.Fatalf("ingested %d, want the same event twice", len(srv.ingested))
	}
	// Pasada 3: ya confirmada, no se repite; la que pide un CLI más nuevo sigue fuera.
	must(t, d.Pass(ctx))
	if got := srv.heartbeats[2].ResyncDone; len(got) != 0 {
		t.Fatalf("resyncDone repeated: %v", got)
	}
	var pending int
	_ = db.QueryRow("SELECT COUNT(*) FROM resync_requests").Scan(&pending)
	if pending != 0 {
		t.Fatalf("pending resyncs = %d", pending)
	}
}

func TestPausedCollectorIsReportedInHeartbeat(t *testing.T) {
	dir := t.TempDir()
	harness := filepath.Join(dir, "harness")
	must(t, os.MkdirAll(harness, 0o755)) // sin usage/: estructura ausente
	srv := &fakeServer{channels: []api.Channel{{ToolKind: fake.FileKind, Provider: "*"}}}
	d, _ := setup(t, srv, fake.NewFile(harness))
	must(t, d.Pass(context.Background()))
	c := srv.heartbeats[0].Collectors[0]
	if c.State != "paused" || c.Reason == nil || *c.Reason != collect.ReasonFormat || c.Since == nil {
		t.Fatalf("collector status = %+v", c)
	}
}

func eventID(raw json.RawMessage) string {
	var e struct {
		EventID string `json:"eventId"`
	}
	_ = json.Unmarshal(raw, &e)
	return e.EventID
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func TestIdleExitAfterNoActivity(t *testing.T) {
	harness := filepath.Join(t.TempDir(), "harness")
	must(t, os.MkdirAll(filepath.Join(harness, "usage"), 0o755))
	src := fake.NewFile(harness)
	srv := &fakeServer{channels: []api.Channel{{ToolKind: fake.FileKind, Provider: "*"}}}
	db, err := statedb.Open(context.Background(), filepath.Join(t.TempDir(), "state.db"))
	must(t, err)
	t.Cleanup(func() { _ = db.Close() })
	d, err := New(Config{DB: db, API: srv, Ingester: srv, Collectors: collect.Registry{src},
		Policy: collect.DefaultPolicy(), Version: "test", IdleExit: 30 * time.Minute,
		Log: slog.New(slog.NewTextHandler(io.Discard, nil))})
	must(t, err)
	now := time.Now()
	d.SetClock(func() time.Time { return now })
	ctx := context.Background()

	now = now.Add(29 * time.Minute)
	if d.Idle(ctx) {
		t.Fatal("idle before 30 min")
	}
	// Uso en la fuente a los 29 min: el plazo vuelve a empezar.
	f := filepath.Join(harness, "usage", "a.jsonl")
	must(t, os.WriteFile(f, nil, 0o644))
	must(t, os.Chtimes(f, now, now))
	now = now.Add(time.Second)
	if d.Idle(ctx) {
		t.Fatal("activity must reset the idle timer")
	}
	now = now.Add(29 * time.Minute)
	if d.Idle(ctx) {
		t.Fatal("idle before 30 min since the last activity")
	}
	now = now.Add(time.Minute)
	if !d.Idle(ctx) {
		t.Fatal("want idle after 30 min without activity")
	}
}

func TestNoIdleExitByDefault(t *testing.T) {
	d, _ := setup(t, &fakeServer{})
	now := time.Now()
	d.SetClock(func() time.Time { return now })
	now = now.Add(24 * time.Hour)
	if d.Idle(context.Background()) {
		t.Fatal("idle exit must be off without IdleExit")
	}
}

// El heartbeat pide un CLI más nuevo (minCliVersion o una relectura): el
// daemon se actualiza tras la pasada; si falla, lo reintenta en una hora.
func TestSelfUpdateWhenServerRequiresANewerCLI(t *testing.T) {
	ctx := context.Background()
	for name, reply := range map[string]api.HeartbeatReply{
		"minCliVersion": {MinCLIVersion: "1.3.0"},
		"resync": {MinCLIVersion: "0.0.0", ResyncRequests: []api.ResyncRequest{
			{ID: "r", ToolKind: fake.Kind, Since: "2026-12-01", MinCLIVersion: "1.3.0"},
		}},
	} {
		t.Run(name, func(t *testing.T) {
			srv := &fakeServer{channels: []api.Channel{{ToolKind: fake.Kind, Provider: "*"}}, replies: []api.HeartbeatReply{reply}}
			db, err := statedb.Open(ctx, filepath.Join(t.TempDir(), "state.db"))
			must(t, err)
			t.Cleanup(func() { _ = db.Close() })
			must(t, statedb.Set(ctx, db, DeviceIDKey, deviceID))
			calls := 0
			fail := true
			d, err := New(Config{DB: db, API: srv, Ingester: srv, Collectors: collect.Registry{fake.NewGenerator("hiberus", 1)},
				Policy: collect.DefaultPolicy(), Version: "1.2.3", Log: slog.New(slog.NewTextHandler(io.Discard, nil)),
				Update: func(context.Context) error {
					calls++
					if fail {
						return errors.New("download failed")
					}
					return nil
				}})
			must(t, err)
			now := time.Now()
			d.SetClock(func() time.Time { return now })

			must(t, d.Pass(ctx))
			if calls != 1 {
				t.Fatalf("update calls = %d, want 1", calls)
			}
			now = now.Add(30 * time.Minute)
			must(t, d.Pass(ctx))
			if calls != 1 {
				t.Fatal("retried before an hour")
			}
			now = now.Add(31 * time.Minute)
			fail = false
			must(t, d.Pass(ctx))
			now = now.Add(2 * time.Hour)
			must(t, d.Pass(ctx))
			if calls != 2 {
				t.Fatalf("update calls = %d, want 2 (retry, then done)", calls)
			}
		})
	}
}

func TestNoSelfUpdateWhenUpToDateOrDevBuild(t *testing.T) {
	ctx := context.Background()
	for _, version := range []string{"1.3.0", "dev"} {
		srv := &fakeServer{channels: []api.Channel{{ToolKind: fake.Kind, Provider: "*"}},
			replies: []api.HeartbeatReply{{MinCLIVersion: "1.3.0"}}}
		db, err := statedb.Open(ctx, filepath.Join(t.TempDir(), "state.db"))
		must(t, err)
		t.Cleanup(func() { _ = db.Close() })
		must(t, statedb.Set(ctx, db, DeviceIDKey, deviceID))
		calls := 0
		d, err := New(Config{DB: db, API: srv, Ingester: srv, Policy: collect.DefaultPolicy(), Version: version,
			Log:    slog.New(slog.NewTextHandler(io.Discard, nil)),
			Update: func(context.Context) error { calls++; return nil }})
		must(t, err)
		must(t, d.Pass(ctx))
		if calls != 0 {
			t.Fatalf("version %s: updated", version)
		}
	}
}

func TestDoctorRunsHourlyAndTravelsInTheHeartbeat(t *testing.T) {
	ctx := context.Background()
	srv := &fakeServer{channels: []api.Channel{{ToolKind: fake.Kind, Provider: "*"}},
		replies: []api.HeartbeatReply{{MinCLIVersion: "0.5.0"}}}
	db, err := statedb.Open(ctx, filepath.Join(t.TempDir(), "state.db"))
	must(t, err)
	t.Cleanup(func() { _ = db.Close() })
	must(t, statedb.Set(ctx, db, DeviceIDKey, deviceID))
	runs := 0
	running := false // el servicio está parado hasta la segunda comprobación
	d, err := New(Config{DB: db, API: srv, Ingester: srv, Policy: collect.DefaultPolicy(), Version: "0.4.0",
		Log: slog.New(slog.NewTextHandler(io.Discard, nil)),
		Doctor: func(ctx context.Context) error {
			runs++
			r := doctor.Report{CheckedAt: time.Now().UTC(), Source: doctor.SourceDaemon, Version: "0.4.0",
				Checks: []collect.Finding{{ID: "forge.service", Status: collect.CheckOK}}}
			if !running {
				r.Checks[0] = collect.Finding{ID: "forge.service", Status: collect.CheckFail, Code: "service_not_installed"}
			}
			return doctor.Save(ctx, db, r)
		}})
	must(t, err)
	now := time.Now()
	d.SetClock(func() time.Time { return now })

	must(t, d.Pass(ctx))
	hb := srv.heartbeats[0].Doctor
	checks, _ := hb["checks"].([]any)
	if runs != 1 || len(checks) != 1 || hb["source"] != doctor.SourceDaemon {
		t.Fatalf("first heartbeat doctor = %v (runs %d)", hb, runs)
	}
	if v, _ := statedb.Get(ctx, db, MinCLIVersionKey); v != "0.5.0" {
		t.Fatalf("min cli version = %q", v)
	}

	running = true
	now = now.Add(30 * time.Minute)
	must(t, d.Pass(ctx))
	if runs != 1 {
		t.Fatal("doctor ran again before an hour")
	}
	now = now.Add(31 * time.Minute)
	must(t, d.Pass(ctx))
	checks, _ = srv.heartbeats[2].Doctor["checks"].([]any)
	if runs != 2 || len(checks) != 0 {
		t.Fatalf("after an hour runs=%d doctor=%v", runs, srv.heartbeats[2].Doctor)
	}
}

// failingIngest no acepta lotes: la cola no se vacía.
type failingIngest struct{ *fakeServer }

func (failingIngest) Ingest(context.Context, []json.RawMessage) (api.IngestResult, error) {
	return api.IngestResult{}, errors.New("connection refused")
}

func TestBackfillIsDoneAfterACompletePassThatEmptiesTheQueue(t *testing.T) {
	srv := &fakeServer{channels: []api.Channel{{ToolKind: fake.Kind, Provider: "*"}}}
	d, _ := setup(t, srv, fake.NewGenerator("hiberus", 3))
	now := time.Date(2026, 12, 15, 9, 30, 0, 0, time.UTC)
	d.SetClock(func() time.Time { return now })
	must(t, d.Pass(context.Background()))
	b := srv.heartbeats[0].Backfill
	if b == nil || b.Since != "2026-12-01" || b.DoneAt == nil || *b.DoneAt != "2026-12-15T09:30:00Z" {
		t.Fatalf("backfill = %+v, want since 2026-12-01 and done at the pass", b)
	}
	// Ya terminada, no se vuelve a anotar.
	now = now.Add(time.Hour)
	must(t, d.Pass(context.Background()))
	if b := srv.heartbeats[1].Backfill; b == nil || *b.DoneAt != "2026-12-15T09:30:00Z" {
		t.Fatalf("second pass backfill = %+v, want the first end", b)
	}
}

func TestBackfillIsNotDoneWithoutChannelListOrWithQueuedEvents(t *testing.T) {
	srv := &fakeServer{channelsErr: errors.New("connection refused")}
	ingest := failingIngest{srv}
	ctx := context.Background()
	db, err := statedb.Open(ctx, filepath.Join(t.TempDir(), "state.db"))
	must(t, err)
	t.Cleanup(func() { _ = db.Close() })
	must(t, statedb.Set(ctx, db, DeviceIDKey, deviceID))
	now := func() time.Time { return time.Date(2026, 11, 30, 23, 30, 0, 0, time.UTC) } // 1 de diciembre en Madrid
	gen := fake.NewGenerator("hiberus", 2)
	gen.Now = now
	d, err := New(Config{DB: db, API: srv, Ingester: ingest, Collectors: []collect.Collector{gen},
		Policy: collect.DefaultPolicy(), Version: "test", Log: slog.New(slog.NewTextHandler(io.Discard, nil))})
	must(t, err)
	d.SetClock(now)

	// Sin lista de canales no se lee nada: la pasada no cuenta.
	must(t, d.Pass(ctx))
	if b := srv.heartbeats[0].Backfill; b == nil || b.Since != "2026-12-01" || b.DoneAt != nil {
		t.Fatalf("without channels backfill = %+v, want started and not done", b)
	}
	// Con lista, pero el envío falla: la cola sigue con usos.
	srv.channelsErr = nil
	srv.channels = []api.Channel{{ToolKind: fake.Kind, Provider: "*"}}
	must(t, d.Pass(ctx))
	if b := srv.heartbeats[1].Backfill; b == nil || b.DoneAt != nil {
		t.Fatalf("with queued events backfill = %+v, want not done", b)
	}
}
