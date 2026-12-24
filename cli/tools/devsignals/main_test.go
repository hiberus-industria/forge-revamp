package main

import (
	"context"
	"log/slog"
	"net"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/channels"
	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/receiver"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
	"github.com/hiberus-industria/forge/cli/internal/translate"
	"github.com/hiberus-industria/forge/cli/internal/translate/signals"
)

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// El camino entero: del puerto del receptor a la cola, con su carpeta.
func TestSignalsBecomeUsage(t *testing.T) {
	h := home.At(filepath.Join(t.TempDir(), "forge"))
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	must(t, err)
	port := l.Addr().(*net.TCPAddr).Port
	must(t, l.Close())
	ctx, cancel := context.WithCancel(context.Background())
	stopped := make(chan error, 1)
	go func() {
		stopped <- receiver.Run(ctx, receiver.Options{Home: h, Version: "test", Port: port, Tools: signals.Tools()})
	}()
	defer func() { cancel(); must(t, <-stopped) }()

	now := time.Now().UTC()
	s := newSession(port, "/home/ana/proyecto")
	for deadline := time.Now().Add(20 * time.Second); ; { // hasta que el receptor atiende
		if err = s.call(ctx, now); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal(err)
		}
	}
	must(t, s.call(ctx, now.Add(time.Second)))

	db, err := statedb.Open(ctx, filepath.Join(t.TempDir(), "state.db"))
	must(t, err)
	defer func() { _ = db.Close() }()
	tools := translate.Tools()
	r := translate.NewRunner(translate.Config{DB: db, Dir: h.Telemetry(), Tools: tools, Env: collect.Env{UserHome: "/home/ana"}, Log: slog.New(slog.DiscardHandler)})
	reports, err := r.Pass(ctx, tools[0], channels.NewFilter([]api.Channel{{ToolKind: "claude_code", Provider: "anthropic"}}), true)
	must(t, err)
	if got := reports[0]; got.Queued != 2 || len(got.Malformed)+len(got.Unknown) != 0 || got.LastWork.IsZero() {
		t.Fatalf("report = %+v", got)
	}
	var events string
	must(t, db.QueryRow("SELECT group_concat(CAST(payload AS TEXT)) FROM outbox").Scan(&events))
	if strings.Count(events, `"path":"~/proyecto"`) != 2 {
		t.Fatalf("events = %s", events)
	}
}
