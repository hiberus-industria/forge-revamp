package supervisor

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"sync/atomic"
	"testing"
	"time"
)

func TestRestartsWithBackoffAndResetsAfterHealthyRun(t *testing.T) {
	p := Policy{Min: 10 * time.Millisecond, Max: 40 * time.Millisecond, Healthy: 100 * time.Millisecond}
	// Duraciones de cada ejecución: tres caídas rápidas, una sana, otra rápida.
	runs := []time.Duration{0, 0, 0, 120 * time.Millisecond, 0}
	var starts []time.Time
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	start := func(context.Context) (func() error, error) {
		starts = append(starts, time.Now())
		i := len(starts) - 1
		if i >= len(runs) {
			cancel()
			return func() error { return nil }, nil
		}
		d := runs[i]
		return func() error { time.Sleep(d); return errors.New("exit status 1") }, nil
	}
	Run(ctx, p, start, slog.New(slog.NewTextHandler(io.Discard, nil)), never)

	if len(starts) != len(runs)+1 {
		t.Fatalf("starts = %d", len(starts))
	}
	gap := func(i int) time.Duration { return starts[i].Sub(starts[i-1]) - runs[i-1] }
	// 10, 20, 40 ms (tope), y tras la ejecución sana vuelve a 10 ms.
	want := []time.Duration{10, 20, 40, 10, 20}
	for i, w := range want {
		g := gap(i + 1)
		w *= time.Millisecond
		if g < w || g > w+25*time.Millisecond {
			t.Fatalf("gap %d = %v, want ~%v", i+1, g, w)
		}
	}
}

func TestStopsWhenCancelled(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		Run(ctx, DefaultPolicy(), func(ctx context.Context) (func() error, error) {
			return func() error { <-ctx.Done(); return ctx.Err() }, nil
		}, slog.New(slog.NewTextHandler(io.Discard, nil)), never)
		close(done)
	}()
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("supervisor did not stop")
	}
}

func never() bool { return false }

// Con la señal de forge update o uninstall, el daemon sale por su cuenta y
// el supervisor no lo relanza.
func TestDoesNotRestartAfterSignal(t *testing.T) {
	var starts atomic.Int32
	var signalled atomic.Bool
	done := make(chan struct{})
	go func() {
		Run(context.Background(), Policy{Min: time.Millisecond, Max: time.Millisecond, Healthy: time.Hour},
			func(context.Context) (func() error, error) {
				starts.Add(1)
				return func() error { signalled.Store(true); return nil }, nil
			}, slog.New(slog.NewTextHandler(io.Discard, nil)), signalled.Load)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("supervisor did not stop")
	}
	if n := starts.Load(); n != 1 {
		t.Fatalf("starts = %d, want 1", n)
	}
}
