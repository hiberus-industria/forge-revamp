package daemon

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/fake"
	"github.com/hiberus-industria/forge/cli/internal/device"
	"github.com/hiberus-industria/forge/cli/internal/doctor"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
	"github.com/hiberus-industria/forge/cli/internal/translate"
)

const deviceID = "0193f2a1-7c4e-7b2a-9d3f-5e6a7b8c9d0e"

// fakeServer hace de API: canales, heartbeat e ingesta.
type fakeServer struct {
	channels    []api.Channel
	channelsErr error
	heartbeats  []api.Heartbeat
	ingested    []json.RawMessage
	// reject es el motivo con el que rechaza todo lo que recibe ("" = lo acepta).
	reject string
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
	if f.reject != "" {
		res := api.IngestResult{}
		for i := range events {
			res.Rejected = append(res.Rejected, api.RejectedEvent{Index: i, Reason: f.reject, Detail: "detalle del servidor"})
		}
		return res, nil
	}
	return api.IngestResult{Accepted: len(events), Rejected: []api.RejectedEvent{}}, nil
}

// legacy abre la base de datos de un equipo que viene de un CLI sin telemetría, donde aún
// leen los recolectores.
func legacy(t *testing.T) *sql.DB {
	t.Helper()
	ctx := context.Background()
	db, err := statedb.Open(ctx, filepath.Join(t.TempDir(), "state.db"))
	must(t, err)
	t.Cleanup(func() { _ = db.Close() })
	must(t, device.Save(ctx, db, device.Registration{ID: deviceID}))
	must(t, statedb.Set(ctx, db, LastPassKey, "2026-12-01T09:00:00Z"))
	return db
}

// collecting es la configuración de un daemon que lee con sources.
func collecting(db *sql.DB, srv *fakeServer, version string, sources ...collect.Collector) Config {
	log := slog.New(slog.DiscardHandler)
	if len(sources) == 0 {
		sources = []collect.Collector{fake.NewGenerator("hiberus", 0)}
	}
	return Config{
		DB: db, API: srv, Ingester: srv, Collectors: sources, Policy: collect.DefaultPolicy(), Version: version, Log: log,
		// Aún no traduce; el servidor puede pedir releer lo de estas herramientas.
		Translators: translate.NewRunner(translate.Config{DB: db, Log: log, Tools: []translate.Tool{{Source: "fake", Kinds: []string{fake.Kind, fake.FileKind}}}}),
	}
}

func setup(t *testing.T, srv *fakeServer, sources ...collect.Collector) (*Daemon, *sql.DB) {
	t.Helper()
	db := legacy(t)
	d, err := New(collecting(db, srv, "test", sources...))
	must(t, err)
	return d, db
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

// Lo que rechaza el servidor va en el heartbeat de la misma pasada, solo con su
// número: ni ids de uso ni textos (D218).
func TestRejectedUsageIsCountedInHeartbeat(t *testing.T) {
	srv := &fakeServer{channels: []api.Channel{{ToolKind: fake.Kind, Provider: "*"}}, reject: "clock"}
	d, _ := setup(t, srv, fake.NewGenerator("hiberus", 2))
	if err := d.Pass(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(srv.heartbeats) != 1 {
		t.Fatalf("heartbeats = %d", len(srv.heartbeats))
	}
	raw, err := json.Marshal(srv.heartbeats[0].Rejected)
	if err != nil {
		t.Fatal(err)
	}
	if want := `[{"toolKind":"` + fake.Kind + `","reason":"clock","count":2}]`; string(raw) != want {
		t.Fatalf("rejected = %s, want %s", raw, want)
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
	if _, err := db.Exec("DELETE FROM settings WHERE key <> ?", LastPassKey); err != nil {
		t.Fatal(err)
	}
	if err := d.Pass(context.Background()); !errors.Is(err, device.ErrNotRegistered) {
		t.Fatalf("Pass = %v", err)
	}
	if len(srv.ingested) != 0 || len(srv.heartbeats) != 0 {
		t.Fatal("unregistered device talked to the server")
	}
}

// El heartbeat sigue las reglas del envío (D216).
func TestHeartbeatBlocksOnlyForKnownCauses(t *testing.T) {
	forbidden := func(typ string) error { return &api.HTTPError{Status: 403, Problem: api.Problem{Type: typ}} }
	for name, tc := range map[string]struct {
		err  error
		want string
	}{
		"dispositivo revocado": {forbidden("urn:forge:device-not-allowed"), queue.BlockedDeviceRevoked},
		"cuenta sin acceso":    {forbidden("urn:forge:no-access"), queue.BlockedNoAccess},
		"sesión caducada":      {api.ErrSessionExpired, queue.BlockedSessionExpired},
		"403 del proxy":        {forbidden(""), ""},
		"401 tras renovar":     {&api.HTTPError{Status: 401}, ""},
		"404":                  {&api.HTTPError{Status: 404}, ""},
		"503":                  {&api.HTTPError{Status: 503}, ""},
	} {
		t.Run(name, func(t *testing.T) {
			ctx := context.Background()
			srv := &failingHeartbeat{err: tc.err}
			srv.channels = []api.Channel{{ToolKind: fake.Kind, Provider: "*"}}
			d, db := setup(t, &srv.fakeServer)
			d.api = srv
			now := time.Now()
			d.now = func() time.Time { return now }
			must(t, d.Pass(ctx))
			b, err := queue.ReadBlocked(ctx, db)
			must(t, err)
			if tc.want != "" {
				if b == nil || b.Reason != tc.want {
					t.Fatalf("blocked = %+v, want %s", b, tc.want)
				}
				return
			}
			if b != nil {
				t.Fatalf("blocked = %+v", b)
			}
			// Espera antes de repetir, y al arreglarse vuelve solo.
			must(t, d.Pass(ctx))
			if srv.tries != 1 {
				t.Fatalf("tries during backoff = %d", srv.tries)
			}
			srv.err = nil
			now = now.Add(time.Minute)
			must(t, d.Pass(ctx))
			if srv.tries != 2 || len(srv.heartbeats) != 1 {
				t.Fatalf("tries = %d, heartbeats = %d", srv.tries, len(srv.heartbeats))
			}
		})
	}
}

// failingHeartbeat falla el heartbeat con err mientras no sea nil.
type failingHeartbeat struct {
	fakeServer
	err   error
	tries int
}

func (f *failingHeartbeat) SendHeartbeat(ctx context.Context, hb api.Heartbeat) (api.HeartbeatReply, error) {
	f.tries++
	if f.err != nil {
		return api.HeartbeatReply{}, f.err
	}
	return f.fakeServer.SendHeartbeat(ctx, hb)
}

// forge login da de alta otro dispositivo con el daemon en marcha (D123): lo que
// quedaba en la cola y el heartbeat salen con el id nuevo.
func TestNewDeviceIsUsedWithoutRestarting(t *testing.T) {
	ctx := context.Background()
	srv := &fakeServer{channels: []api.Channel{{ToolKind: fake.Kind, Provider: "*"}}}
	d, db := setup(t, srv, fake.NewGenerator("hiberus", 2))
	must(t, queue.Block(ctx, db, queue.BlockedDeviceRevoked, errors.New("403"), d.now()))
	must(t, d.Pass(ctx)) // encola y no envía

	const replaced = "0193f2a1-7c4e-7b2a-9d3f-000000000002"
	must(t, device.Save(ctx, db, device.Registration{ID: replaced}))
	must(t, queue.Unblock(ctx, db))
	must(t, d.Pass(ctx))
	if len(srv.ingested) != 4 {
		t.Fatalf("sent %d, want 4", len(srv.ingested))
	}
	for _, raw := range srv.ingested {
		var e struct{ DeviceID string }
		must(t, json.Unmarshal(raw, &e))
		if e.DeviceID != replaced {
			t.Fatalf("sent with device %q", e.DeviceID)
		}
	}
	if len(srv.heartbeats) != 1 || srv.heartbeats[0].DeviceID != replaced {
		t.Fatalf("heartbeats = %+v", srv.heartbeats)
	}
}

// El login termina mientras el heartbeat viaja con el id anterior: su 403 no
// vuelve a parar el envío.
func TestHeartbeatOfAReplacedDeviceDoesNotBlock(t *testing.T) {
	ctx := context.Background()
	srv := &fakeServer{channels: []api.Channel{{ToolKind: fake.Kind, Provider: "*"}}}
	d, db := setup(t, srv)
	d.api = &replacingHeartbeat{fakeServer: srv, login: func() {
		must(t, device.Save(ctx, db, device.Registration{ID: "dev-2"}))
	}}
	must(t, d.Pass(ctx))
	if b, err := queue.ReadBlocked(ctx, db); err != nil || b != nil {
		t.Fatalf("blocked = %+v err=%v", b, err)
	}
	must(t, d.Pass(ctx))
	if len(srv.heartbeats) != 1 || srv.heartbeats[0].DeviceID != "dev-2" {
		t.Fatalf("heartbeats = %+v", srv.heartbeats)
	}
}

// replacingHeartbeat rechaza el primer dispositivo que ve, justo después de que
// login registre otro.
type replacingHeartbeat struct {
	*fakeServer
	login func()
	done  bool
}

func (r *replacingHeartbeat) SendHeartbeat(ctx context.Context, hb api.Heartbeat) (api.HeartbeatReply, error) {
	if !r.done {
		r.done = true
		r.login()
		return api.HeartbeatReply{}, &api.HTTPError{Status: 403, Problem: api.Problem{Type: "urn:forge:device-not-allowed"}}
	}
	return r.fakeServer.SendHeartbeat(ctx, hb)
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
	db := legacy(t)
	d, err := New(collecting(db, srv, "1.2.3", fake.NewFile(harness)))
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
			calls := 0
			fail := true
			c := collecting(legacy(t), srv, "1.2.3", fake.NewGenerator("hiberus", 1))
			c.Update = func(context.Context) error {
				calls++
				if fail {
					return errors.New("download failed")
				}
				return nil
			}
			d, err := New(c)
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
		calls := 0
		c := collecting(legacy(t), srv, version)
		c.Update = func(context.Context) error { calls++; return nil }
		d, err := New(c)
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
	db := legacy(t)
	runs := 0
	running := false // el servicio está parado hasta la segunda comprobación
	c := collecting(db, srv, "0.4.0")
	c.Doctor = func(ctx context.Context) error {
		runs++
		r := doctor.Report{CheckedAt: time.Now().UTC(), Source: doctor.SourceDaemon, Version: "0.4.0",
			Checks: []harnesscfg.Finding{{ID: "forge.service", Status: harnesscfg.CheckOK}}}
		if !running {
			r.Checks[0] = harnesscfg.Finding{ID: "forge.service", Status: harnesscfg.CheckFail, Code: "service_not_installed"}
		}
		return doctor.Save(ctx, db, r)
	}
	d, err := New(c)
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
