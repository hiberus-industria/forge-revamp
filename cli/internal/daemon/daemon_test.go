package daemon

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"path/filepath"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/collect/fake"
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
}

func (f *fakeServer) Channels(context.Context) ([]api.Channel, error) {
	return f.channels, f.channelsErr
}

func (f *fakeServer) SendHeartbeat(_ context.Context, hb api.Heartbeat) (api.HeartbeatReply, error) {
	f.heartbeats = append(f.heartbeats, hb)
	return api.HeartbeatReply{MinCLIVersion: "0.0.0"}, nil
}

func (f *fakeServer) Ingest(_ context.Context, events []json.RawMessage) (api.IngestResult, error) {
	f.ingested = append(f.ingested, events...)
	return api.IngestResult{Accepted: len(events), Rejected: []api.RejectedEvent{}}, nil
}

func setup(t *testing.T, srv *fakeServer, sources ...Source) (*Daemon, *sql.DB) {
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
	d, err := New(Config{DB: db, API: srv, Ingester: srv, Sources: sources, Version: "test",
		Log: slog.New(slog.NewTextHandler(io.Discard, nil))})
	if err != nil {
		t.Fatal(err)
	}
	return d, db
}

func TestUnmappedChannelIsNotSentAndIsCounted(t *testing.T) {
	srv := &fakeServer{channels: []api.Channel{{ToolKind: fake.Kind, Provider: "hiberus"}}}
	d, _ := setup(t, srv, fake.New("hiberus", 2), fake.New("personal", 3))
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
	d, _ := setup(t, srv, fake.New("lo-que-sea", 2))
	if err := d.Pass(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(srv.ingested) != 2 {
		t.Fatalf("sent %d, want 2", len(srv.ingested))
	}
}

func TestWithoutChannelListNothingIsReadNorDiscarded(t *testing.T) {
	srv := &fakeServer{channelsErr: errors.New("connection refused")}
	src := fake.New("hiberus", 2)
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
	d, db := setup(t, srv, fake.New("x", 1))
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
	d, db := setup(t, srv, fake.New("anthropic", 2))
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
