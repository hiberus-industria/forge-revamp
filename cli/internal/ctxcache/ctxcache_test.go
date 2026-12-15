package ctxcache

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
)

type fakeAPI struct {
	calls []api.ContextQuery
	fail  bool
}

func (f *fakeAPI) Context(_ context.Context, q api.ContextQuery) (api.MeContext, error) {
	if f.fail {
		return api.MeContext{}, errors.New("offline")
	}
	f.calls = append(f.calls, q)
	return api.MeContext{Today: "2026-12-15", TodayEUR: q.Repo + "@" + q.Branch}, nil
}

func TestWantRefreshAndTTL(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 15, 9, 0, 0, 0, time.UTC)
	c := New(t.TempDir()).WithClock(func() time.Time { return now })
	q := Query{Repo: "github.com/hiberus/picking", Branch: "56-login"}
	if err := c.Want(q); err != nil {
		t.Fatal(err)
	}
	wanted, err := c.Wanted()
	if err != nil || len(wanted) != 1 || wanted[0] != q {
		t.Fatalf("Wanted = %v, %v", wanted, err)
	}
	f := &fakeAPI{}
	n, err := c.Refresh(ctx, f, "dev-1", wanted, false)
	if err != nil || n != 2 {
		t.Fatalf("Refresh = %d, %v (the no-repo key always goes)", n, err)
	}
	if f.calls[1].DeviceID != "dev-1" || f.calls[1].Repo != q.Repo {
		t.Fatalf("calls = %+v", f.calls)
	}
	file, _ := c.Read()
	e, ok, _ := file.Lookup(q)
	if !ok || e.Context.TodayEUR != q.Repo+"@"+q.Branch {
		t.Fatalf("Lookup = %+v, %v", e, ok)
	}
	// Dentro del TTL no se pide nada; pasado, se vuelve a pedir.
	if n, _ := c.Refresh(ctx, f, "dev-1", wanted, false); n != 0 {
		t.Fatalf("within TTL = %d", n)
	}
	now = now.Add(TTL + time.Second)
	if n, _ := c.Refresh(ctx, f, "dev-1", wanted, true); n != 0 {
		t.Fatalf("onlyMissing with entries = %d", n)
	}
	if n, _ := c.Refresh(ctx, f, "dev-1", wanted, false); n != 2 {
		t.Fatalf("after TTL = %d", n)
	}
	// Sin red, la caché vieja se queda.
	now = now.Add(TTL + time.Second)
	if _, err := c.Refresh(ctx, &fakeAPI{fail: true}, "dev-1", wanted, false); err == nil {
		t.Fatal("want error")
	}
	if file, _ := c.Read(); len(file.Entries) != 2 {
		t.Fatalf("entries lost offline: %v", file.Entries)
	}
}

func TestWantedForgetsOldKeys(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()
	c := New(dir).WithClock(func() time.Time { return now })
	if err := c.Want(Query{Repo: "r", Branch: "b"}); err != nil {
		t.Fatal(err)
	}
	now = now.Add(WantedFor + time.Minute)
	if w, _ := c.Wanted(); len(w) != 0 {
		t.Fatalf("Wanted = %v", w)
	}
	if entries, _ := os.ReadDir(filepath.Join(dir, "context-wanted")); len(entries) != 0 {
		t.Fatal("old key not removed")
	}
}

func TestLookupFallsBackToGeneral(t *testing.T) {
	f := File{Entries: map[string]Entry{
		Query{Repo: "a", Branch: "x"}.Key(): {Query: Query{Repo: "a", Branch: "x"}, FetchedAt: time.Unix(10, 0)},
		Query{Repo: "b", Branch: "y"}.Key(): {Query: Query{Repo: "b", Branch: "y"}, FetchedAt: time.Unix(20, 0)},
	}}
	_, ok, fb := f.Lookup(Query{Repo: "c"})
	if ok || fb == nil || fb.Repo != "b" {
		t.Fatalf("fallback = %+v", fb)
	}
}

func TestStatusAndInvalidate(t *testing.T) {
	ctx := context.Background()
	c := New(t.TempDir())
	if err := c.Put(ctx, Query{}, api.MeContext{Today: "2026-12-15"}); err != nil {
		t.Fatal(err)
	}
	if err := c.SetStatus(ctx, []Collector{{Kind: "opencode", Version: "2.5.0", Status: "paused"}}, "session_expired"); err != nil {
		t.Fatal(err)
	}
	if err := c.Invalidate(ctx); err != nil {
		t.Fatal(err)
	}
	f, _ := c.Read()
	if f.Blocked != "session_expired" || len(f.Collectors) != 1 || !f.Entries[Query{}.Key()].Stale {
		t.Fatalf("file = %+v", f)
	}
}
