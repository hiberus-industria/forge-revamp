package supervisor

import (
	"context"
	"errors"
	"log/slog"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/control"
	"github.com/hiberus-industria/forge/cli/internal/home"
)

var quiet = slog.New(slog.DiscardHandler)

// fast acorta los plazos y prepara un centro.
func fast(t *testing.T, grace time.Duration) home.Home {
	t.Helper()
	poll, g, busy := signalPoll, signalGrace, busyPoll
	t.Cleanup(func() { signalPoll, signalGrace, busyPoll = poll, g, busy })
	signalPoll, signalGrace, busyPoll = 5*time.Millisecond, grace, 5*time.Millisecond
	h := home.At(filepath.Join(t.TempDir(), "forge"))
	if err := h.Ensure(); err != nil {
		t.Fatal(err)
	}
	return h
}

// fake es un proceso de mentira que termina con end.
type fake struct {
	end         chan struct{}
	once        sync.Once
	stop, kills atomic.Int32
}

func newFake() *fake       { return &fake{end: make(chan struct{})} }
func (f *fake) terminate() { f.once.Do(func() { close(f.end) }) }
func (f *fake) process(stubborn bool) Process {
	return Process{
		Wait: func() error { <-f.end; return nil },
		Stop: func() {
			f.stop.Add(1)
			if !stubborn {
				f.terminate()
			}
		},
		Kill: func() { f.kills.Add(1); f.terminate() },
	}
}

// keep lanza Keep y devuelve los procesos según arrancan.
func keep(ctx context.Context, h home.Home, p Policy, busy func() bool, stubborn bool) (started <-chan *fake, done <-chan struct{}) {
	s, d := make(chan *fake, 100), make(chan struct{})
	go func() {
		defer close(d)
		Keep(ctx, h, Child{Name: "x", Policy: p, Busy: busy, Start: func() (Process, error) {
			f := newFake()
			s <- f
			return f.process(stubborn), nil
		}}, quiet)
	}()
	return s, d
}

func within[T any](t *testing.T, what string, c <-chan T) T {
	t.Helper()
	select {
	case v := <-c:
		return v
	case <-time.After(5 * time.Second):
		t.Fatalf("timeout: %s", what)
		panic("unreachable")
	}
}

func TestRestartsWithBackoffAndResetsAfterHealthyRun(t *testing.T) {
	h := fast(t, time.Minute)
	p := Policy{Healthy: 150 * time.Millisecond, Again: 5 * time.Millisecond, Min: 20 * time.Millisecond, Max: 80 * time.Millisecond}
	// Duraciones de cada ejecución: cuatro caídas rápidas, una sana, otra rápida.
	runs := []time.Duration{0, 0, 0, 0, 200 * time.Millisecond, 0}
	want := []time.Duration{20, 40, 80, 80, 5, 20}
	var starts []time.Time
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	Keep(ctx, h, Child{Policy: p, Start: func() (Process, error) {
		starts = append(starts, time.Now())
		i := len(starts) - 1
		if i == len(runs) {
			cancel()
			return Process{}, errors.New("over")
		}
		if i%2 == 1 && runs[i] == 0 { // uno que ni siquiera arranca cuenta igual
			return Process{}, errors.New("cannot start")
		}
		return Process{Wait: func() error { time.Sleep(runs[i]); return errors.New("exit status 1") }, Stop: func() {}, Kill: func() {}}, nil
	}}, quiet)
	if len(starts) != len(runs)+1 {
		t.Fatalf("starts = %d", len(starts))
	}
	for i, w := range want {
		// Solo el mínimo: por arriba depende de lo cargado que esté el equipo.
		if gap := starts[i+1].Sub(starts[i]) - runs[i]; gap < w*time.Millisecond {
			t.Errorf("gap %d = %v, want at least %v ms", i+1, gap, int(w))
		}
	}
	if gap := starts[5].Sub(starts[4]) - runs[4]; gap >= p.Max {
		t.Errorf("after a healthy run it waited %v", gap)
	}
}

// Tras forge update el proceso sale solo y vuelve al momento, también si estaba
// esperando para no fallar en bucle.
func TestRestartSignalRelaunchesAtOnce(t *testing.T) {
	h := fast(t, time.Minute)
	ctx, cancel := context.WithCancel(context.Background())
	slow := Policy{Healthy: time.Hour, Min: time.Hour, Max: time.Hour}
	started, done := keep(ctx, h, slow, nil, false)
	first := within(t, "first start", started)
	if err := control.Send(h, control.Restart); err != nil {
		t.Fatal(err)
	}
	first.terminate()
	second := within(t, "relaunch after the signal", started)
	second.terminate() // falla: espera una hora…
	select {
	case <-started:
		t.Fatal("a failing process must wait")
	case <-time.After(50 * time.Millisecond):
	}
	if err := control.Send(h, control.Restart); err != nil { // …o a que lo arreglen
		t.Fatal(err)
	}
	third := within(t, "relaunch while waiting", started)
	if first.stop.Load()+first.kills.Load()+second.kills.Load() != 0 {
		t.Error("they leave on their own")
	}
	cancel()
	within(t, "Keep returns", done)
	if third.stop.Load() != 1 {
		t.Error("the last one was not asked to stop")
	}
}

// El que no hace caso de la señal muere al acabar el plazo.
func TestKillsTheOneThatIgnoresTheSignal(t *testing.T) {
	h := fast(t, 50*time.Millisecond)
	ctx, cancel := context.WithCancel(context.Background())
	p := Policy{Healthy: time.Hour, Min: time.Hour, Max: time.Hour}
	started, done := keep(ctx, h, p, nil, true)
	stuck := within(t, "first start", started)
	if err := control.Send(h, control.Restart); err != nil {
		t.Fatal(err)
	}
	last := within(t, "relaunch", started)
	if stuck.kills.Load() != 1 {
		t.Errorf("kills = %d", stuck.kills.Load())
	}
	cancel()
	within(t, "Keep returns", done)
	if last.stop.Load() != 1 || last.kills.Load() != 1 {
		t.Errorf("on cancel: stop %d, kill %d", last.stop.Load(), last.kills.Load())
	}
}

// Con la señal de parada no se relanza, aunque el proceso salga antes de que el
// guardián la vea.
func TestDoesNotRelaunchAfterStop(t *testing.T) {
	h := fast(t, time.Minute)
	started, done := keep(context.Background(), h, Policy{}, nil, false)
	f := within(t, "first start", started)
	if err := control.Send(h, control.Stop); err != nil {
		t.Fatal(err)
	}
	f.terminate()
	within(t, "Keep returns", done)
	if len(started) != 0 {
		t.Fatal("relaunched")
	}
}

func TestWaitsForTheOneThatIsNotItsOwn(t *testing.T) {
	h := fast(t, time.Minute)
	ctx, cancel := context.WithCancel(context.Background())
	var busy atomic.Bool
	busy.Store(true)
	started, done := keep(ctx, h, Policy{}, busy.Load, false)
	select {
	case <-started:
		t.Fatal("started while another one runs")
	case <-time.After(50 * time.Millisecond):
	}
	busy.Store(false)
	within(t, "start", started)
	cancel()
	within(t, "Keep returns", done)

	// Si se cancela, no espera más ni lanza nada.
	busy.Store(true)
	started, done = keep(ctx, h, Policy{}, busy.Load, false)
	within(t, "Keep returns while another one runs", done)
	busy.Store(false)
	started2, done := keep(ctx, h, Policy{}, busy.Load, false)
	within(t, "Keep returns", done)
	if len(started)+len(started2) != 0 {
		t.Error("started after being cancelled")
	}
}
