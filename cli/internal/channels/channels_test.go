package channels

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

type lister struct {
	items []api.Channel
	err   error
	calls int
}

func (l *lister) Channels(context.Context) ([]api.Channel, error) {
	l.calls++
	return l.items, l.err
}

func TestFilterExactAndWildcard(t *testing.T) {
	f := NewFilter([]api.Channel{
		{ToolKind: "opencode", Provider: "github-copilot"},
		{ToolKind: "copilot_cli", Provider: AnyProvider},
	})
	cases := []struct {
		tool, provider string
		want           bool
	}{
		{"opencode", "github-copilot", true},
		{"opencode", "anthropic", false},
		{"copilot_cli", "github", true},
		{"claude_code", "anthropic", false},
	}
	for _, c := range cases {
		if got := f.Allows(c.tool, c.provider); got != c.want {
			t.Errorf("Allows(%s, %s) = %v", c.tool, c.provider, got)
		}
	}
	if NewFilter(nil).Allows("opencode", "x") {
		t.Error("empty list allows a channel")
	}
}

func TestRefreshCachesAndSurvivesOutage(t *testing.T) {
	ctx := context.Background()
	db, err := statedb.Open(ctx, filepath.Join(t.TempDir(), "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	s := NewStore(db)
	now := time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }

	l := &lister{err: errors.New("down")}
	if _, _, err := s.Refresh(ctx, l, 15*time.Minute); !errors.Is(err, ErrNoList) {
		t.Fatalf("first refresh offline: %v", err)
	}
	l.items, l.err = []api.Channel{{ToolKind: "opencode", Provider: "*"}}, nil
	if _, fresh, err := s.Refresh(ctx, l, 15*time.Minute); err != nil || !fresh {
		t.Fatal(err)
	}
	// Dentro de maxAge no se pide.
	now = now.Add(time.Minute)
	if _, fresh, err := s.Refresh(ctx, l, 15*time.Minute); err != nil || !fresh || l.calls != 2 {
		t.Fatalf("calls = %d, err = %v", l.calls, err)
	}
	// Caducada y servidor caído: vale la cacheada, y lo dice.
	now = now.Add(time.Hour)
	l.items, l.err = nil, errors.New("down")
	f, fresh, err := s.Refresh(ctx, l, 15*time.Minute)
	if err != nil || fresh || !f.Allows("opencode", "x") || l.calls != 3 {
		t.Fatalf("cached filter: err=%v calls=%d", err, l.calls)
	}
}

// Un canal que entra en la lista deja de contar como descartado.
func TestMappedChannelsAreForgotten(t *testing.T) {
	ctx := context.Background()
	db, err := statedb.Open(ctx, filepath.Join(t.TempDir(), "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	s := NewStore(db)
	ch := func(tool, provider string) api.DiscardedChannel {
		return api.DiscardedChannel{ToolKind: tool, ProviderRaw: provider}
	}
	if err := s.AddDiscarded(ctx, map[api.DiscardedChannel]int64{ch("a", "x"): 1, ch("a", "y"): 2, ch("b", "x"): 3, ch("c", "x"): 4}); err != nil {
		t.Fatal(err)
	}
	l := &lister{items: []api.Channel{{ToolKind: "a", Provider: "x"}, {ToolKind: "b", Provider: AnyProvider}}}
	if _, _, err := s.Refresh(ctx, l, time.Minute); err != nil {
		t.Fatal(err)
	}
	got, err := s.Discarded(ctx)
	if err != nil || len(got) != 2 || got[0].ToolKind != "c" || got[1].ProviderRaw != "y" {
		t.Fatalf("discarded = %+v, %v", got, err)
	}
}
