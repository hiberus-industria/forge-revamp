package setup_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/device"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/setup"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

type harness struct {
	kind      string
	installed bool
	targets   []string
	applied   int
}

func (h *harness) Kind() string { return h.kind }
func (h *harness) Detect(collect.Env) harnesscfg.Detection {
	return harnesscfg.Detection{Installed: h.installed, Version: "1.0.0"}
}
func (h *harness) Tested() collect.VersionRange         { return collect.VersionRange{} }
func (h *harness) Activity(collect.Env, time.Time) bool { return false }
func (h *harness) Collect(context.Context, collect.Env, collect.Cursor, time.Time) (collect.Batch, collect.Cursor, error) {
	return collect.Batch{}, collect.Cursor{}, nil
}

type configurable struct{ harness }

func (c *configurable) Targets(collect.Env) []string { return c.targets }
func (c *configurable) Configure(collect.Env) ([]string, error) {
	c.applied++
	return c.targets, nil
}

func TestDetectListsInstalledAndConfigurableHarnesses(t *testing.T) {
	claude := &harness{kind: "claude_code", installed: true}
	absent := &harness{kind: "opencode"}
	vscode := &configurable{harness{kind: "copilot_vscode", targets: []string{"settings.json"}}}
	reg := collect.Registry{claude, absent, vscode}

	hs := setup.Detect(reg, collect.Env{})
	if len(hs) != 2 || hs[0].Name != "Claude Code" || hs[1].Name != "Copilot en VS Code" || hs[1].Installed {
		t.Fatalf("detected = %+v", hs)
	}
	if got := setup.Targets(hs); len(got) != 1 {
		t.Fatalf("targets = %v", got)
	}
	changed, err := setup.Configure(reg, collect.Env{})
	if err != nil || len(changed) != 1 || vscode.applied != 1 {
		t.Fatalf("configure changed=%v err=%v applied=%d", changed, err, vscode.applied)
	}
}

type ingester struct{}

func (ingester) Ingest(_ context.Context, events []json.RawMessage) (api.IngestResult, error) {
	return api.IngestResult{Accepted: len(events), Rejected: []api.RejectedEvent{}}, nil
}

func openDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := statedb.Open(context.Background(), filepath.Join(t.TempDir(), "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := device.Save(context.Background(), db, device.Registration{ID: "dev-1"}); err != nil {
		t.Fatal(err)
	}
	return db
}

func events(t *testing.T, from, to int, kind string) []event.UsageEvent {
	t.Helper()
	var out []event.UsageEvent
	for i := from; i < to; i++ {
		id, err := event.ID(kind, fmt.Sprint(i))
		if err != nil {
			t.Fatal(err)
		}
		cost := 0.5
		out = append(out, event.UsageEvent{
			Schema: event.SchemaVersion, EventID: id, OccurredAt: time.Now().UTC(), DeviceID: "d",
			Tool: event.Tool{Kind: kind}, ParserRev: 1, Session: event.Session{ExternalID: "s"},
			Provider: event.Provider{Raw: "p"}, Model: event.Model{Raw: "m"}, Speed: "standard",
			Reported: event.Reported{CostUSD: &cost},
		})
	}
	return out
}

func TestWatcherFollowsTheDaemonBackfill(t *testing.T) {
	ctx := context.Background()
	db := openDB(t)
	q := queue.New(db)
	sender := queue.NewSender(db, q, ingester{})
	// Lo enviado antes de setup no cuenta en el resumen.
	if _, err := q.Enqueue(ctx, events(t, 0, 2, "opencode")); err != nil {
		t.Fatal(err)
	}
	if _, err := sender.Flush(ctx); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	if err := statedb.Set(ctx, db, "last_pass", start.Add(-time.Hour).UTC().Format(time.RFC3339)); err != nil {
		t.Fatal(err)
	}
	w, err := setup.NewWatcher(ctx, db, "last_pass", start)
	if err != nil {
		t.Fatal(err)
	}
	p, err := w.Progress(ctx)
	if err != nil || p.Done() || p.Passed || p.SentEvents() != 0 {
		t.Fatalf("before the pass = %+v err=%v", p, err)
	}

	// El daemon lee y encola; aún no ha enviado.
	if _, err := q.Enqueue(ctx, events(t, 10, 14, "opencode")); err != nil {
		t.Fatal(err)
	}
	if p, _ = w.Progress(ctx); p.Pending != 4 || p.Fraction() != 0 {
		t.Fatalf("enqueued = %+v", p)
	}
	// Envía y termina la pasada.
	if _, err := sender.Flush(ctx); err != nil {
		t.Fatal(err)
	}
	if err := statedb.Set(ctx, db, "last_pass", time.Now().UTC().Format(time.RFC3339)); err != nil {
		t.Fatal(err)
	}
	p, err = w.Progress(ctx)
	if err != nil || !p.Done() || p.SentEvents() != 4 || p.Fraction() != 1 {
		t.Fatalf("done = %+v err=%v", p, err)
	}
	if p.Sent[0].CostUSD != 2 {
		t.Fatalf("cost = %v, want 2 (only what setup saw)", p.Sent[0].CostUSD)
	}
}
