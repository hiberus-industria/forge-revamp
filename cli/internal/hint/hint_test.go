package hint

import (
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/ctxcache"
	"github.com/hiberus-industria/forge/cli/internal/queue"
)

func ptr[T any](v T) *T { return &v }

var picking = ctxcache.Query{Repo: "github.com/hiberus/picking", Branch: "56-login"}

func cacheWith(q ctxcache.Query, c api.MeContext) ctxcache.File {
	return ctxcache.File{Entries: map[string]ctxcache.Entry{q.Key(): {Query: q, Context: c}}}
}

// Martes 15 de diciembre de 2026, 10:00 en Madrid.
var now = time.Date(2026, 12, 15, 9, 0, 0, 0, time.UTC)

func resolved(number string) api.ContextTarget {
	return api.ContextTarget{Status: "resolved", Source: ptr("work_item"), ChargeCode: &api.ChargeCode{ID: "c", Number: ptr(number), Name: "Diseño"}}
}

func TestResolvedTaskWithTodaySpend(t *testing.T) {
	r := Compose(Facts{Cache: cacheWith(picking, api.MeContext{Today: "2026-12-15", Target: resolved("4821"), TodayEUR: "11.304512"}), Query: picking}, now)
	if got := Line(r.Segments); got != "◆ #4821 hoy 11,30 €" {
		t.Fatalf("line = %q", got)
	}
	if !r.Known {
		t.Fatal("known")
	}
}

func TestUnresolvedAndYesterday(t *testing.T) {
	c := api.MeContext{Today: "2026-12-15", Target: api.ContextTarget{Status: "unresolved"}, TodayEUR: "0.000000", Unconfirmed: []string{"2026-12-14"}}
	if got := Line(Compose(Facts{Cache: cacheWith(picking, c), Query: picking}, now).Segments); got != "◇ sin tarea  ◇ ayer sin confirmar" {
		t.Fatalf("line = %q", got)
	}
	c.Unconfirmed = []string{"2026-12-10", "2026-12-14"}
	if got := Line(Compose(Facts{Cache: cacheWith(picking, c), Query: picking}, now).Segments); got != "◇ sin tarea  ◇ 2 días sin confirmar" {
		t.Fatalf("line = %q", got)
	}
}

func TestCloseCountdownFromThe25th(t *testing.T) {
	at := time.Date(2026, 12, 28, 9, 0, 0, 0, time.UTC)
	c := api.MeContext{Today: "2026-12-28", Target: resolved("4821"), TodayEUR: "1.5", Unconfirmed: []string{"2026-12-23", "2026-12-24"},
		Close: &api.CloseCountdown{Period: "2026-12", Target: "2026-12-31", DaysLeft: ptr(3)}}
	got := Line(Compose(Facts{Cache: cacheWith(picking, c), Query: picking}, at).Segments)
	if got != "◆ #4821 hoy 1,50 €  ◇ 2 días sin confirmar, cierre en 3 días" {
		t.Fatalf("line = %q", got)
	}
}

func TestClosePendingAfterTheTarget(t *testing.T) {
	at := time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC)
	c := api.MeContext{Today: "2026-12-10", Target: resolved("4821"), TodayEUR: "1.5", Unconfirmed: []string{"2026-11-27", "2026-12-09"},
		Close: &api.CloseCountdown{Period: "2026-11", Target: "2026-12-02"}}
	got := Line(Compose(Facts{Cache: cacheWith(picking, c), Query: picking}, at).Segments)
	if got != "◆ #4821 hoy 1,50 €  ◇ 2 días sin confirmar, cierre pendiente" {
		t.Fatalf("line = %q", got)
	}
}

func TestContextPausedAndBlocked(t *testing.T) {
	f := cacheWith(picking, api.MeContext{Today: "2026-12-15", Target: resolved("4821"), TodayEUR: "2"})
	f.Collectors = []ctxcache.Collector{{Kind: "opencode", Version: "2.5.0", Status: "paused"}, {Kind: "claude_code", Version: "2.2.0", Status: "untested"}}
	f.Blocked = "session_expired"
	got := Line(Compose(Facts{Cache: f, Query: picking, ContextPct: ptr(78.4)}, now).Segments)
	want := "◇ Forge: sesión caducada, forge login  ◆ #4821 hoy 2,00 €  ▲ contexto 78 %  ◇ Forge no lee opencode 2.5"
	if got != want {
		t.Fatalf("line = %q\nwant  %q", got, want)
	}
	if got := Compose(Facts{Cache: f, Query: picking, ContextPct: ptr(69.9)}, now); Line(got.Segments) == want {
		t.Fatal("69,9 % must not warn")
	}
}

func TestBlockedTexts(t *testing.T) {
	for reason, want := range map[string]string{
		queue.BlockedSessionExpired: "◇ Forge: sesión caducada, forge login",
		queue.BlockedDeviceRevoked:  "◇ Forge: dispositivo revocado, forge login",
		queue.BlockedNoAccess:       "◇ Forge: tu cuenta no tiene acceso",
	} {
		if got := Line(Compose(Facts{Cache: ctxcache.File{Blocked: reason}}, now).Segments); got != want {
			t.Errorf("%s: %q, want %q", reason, got, want)
		}
	}
}

func TestUnknownBranchUsesFallbackForReminders(t *testing.T) {
	f := cacheWith(ctxcache.Query{}, api.MeContext{Today: "2026-12-15", Target: api.ContextTarget{Status: "unresolved"}, Unconfirmed: []string{"2026-12-14"}})
	r := Compose(Facts{Cache: f, Query: picking}, now)
	if r.Known || Line(r.Segments) != "◇ ayer sin confirmar" {
		t.Fatalf("result = %+v", r)
	}
}

func TestStaleCacheHidesTodaySpend(t *testing.T) {
	c := api.MeContext{Today: "2026-12-14", Target: resolved("4821"), TodayEUR: "9"}
	if got := Line(Compose(Facts{Cache: cacheWith(picking, c), Query: picking}, now).Segments); got != "◆ #4821" {
		t.Fatalf("line = %q", got)
	}
}

func TestEUR(t *testing.T) {
	for in, want := range map[string]string{"11.304512": "11,30 €", "1234.565": "1.234,57 €", "0": "0,00 €", "-3.2": "-3,20 €"} {
		if got := EUR(in); got != want {
			t.Errorf("EUR(%q) = %q, want %q", in, got, want)
		}
	}
}
