package control

import (
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/home"
)

func newHome(t *testing.T) home.Home {
	t.Helper()
	h := home.At(filepath.Join(t.TempDir(), "forge"))
	if err := h.Ensure(); err != nil {
		t.Fatal(err)
	}
	return h
}

// Una señal anterior al arranque no cuenta; una nueva la ven todos los
// procesos (el daemon y el supervisor), sin que nadie la consuma.
func TestWatcherSeesOnlySignalsSentAfterIt(t *testing.T) {
	h := newHome(t)
	if err := Send(h, Restart); err != nil {
		t.Fatal(err)
	}
	daemon, supervisor := NewWatcher(h), NewWatcher(h)
	if _, ok := daemon.Check(); ok {
		t.Fatal("old signal seen")
	}
	if err := Send(h, Restart); err != nil {
		t.Fatal(err)
	}
	for _, w := range []*Watcher{daemon, supervisor, daemon} {
		if k, ok := w.Check(); !ok || k != Restart {
			t.Fatalf("got %q, %v", k, ok)
		}
	}
	if _, ok := NewWatcher(h).Check(); ok {
		t.Fatal("a process started after the signal sees it")
	}
}

func TestStopWinsOverRestart(t *testing.T) {
	h := newHome(t)
	w := NewWatcher(h)
	for _, k := range []Kind{Restart, Stop} {
		if err := Send(h, k); err != nil {
			t.Fatal(err)
		}
	}
	if k, _ := w.Check(); k != Stop {
		t.Fatalf("got %q", k)
	}
}

func TestWaitReturnsOnSignalOrDone(t *testing.T) {
	h := newHome(t)
	w := NewWatcher(h)
	go func() {
		time.Sleep(30 * time.Millisecond)
		_ = Send(h, Stop)
	}()
	if k, ok := w.Wait(make(chan struct{}), 10*time.Millisecond); !ok || k != Stop {
		t.Fatalf("got %q, %v", k, ok)
	}
	done := make(chan struct{})
	close(done)
	if _, ok := NewWatcher(h).Wait(done, time.Hour); ok {
		t.Fatal("signal without one")
	}
}

func TestDaemonInfo(t *testing.T) {
	h := newHome(t)
	if _, ok, err := ReadDaemonInfo(h); ok || err != nil {
		t.Fatalf("ok = %v, err = %v", ok, err)
	}
	in := DaemonInfo{PID: 42, Version: "0.4.0", StartedAt: time.Now().UTC().Truncate(time.Second)}
	if err := WriteDaemonInfo(h, in); err != nil {
		t.Fatal(err)
	}
	out, ok, err := ReadDaemonInfo(h)
	if err != nil || !ok || out != in {
		t.Fatalf("got %+v, %v, %v", out, ok, err)
	}
}

// En Windows no se puede sustituir un fichero que otro está leyendo: forge update lee
// daemon.json mientras el daemon nuevo lo escribe.
func TestInfoIsWrittenWhileOthersReadIt(t *testing.T) {
	h := newHome(t)
	var stop atomic.Bool
	done := make(chan struct{})
	go func() {
		defer close(done)
		for !stop.Load() {
			_, _, _ = ReadDaemonInfo(h)
			time.Sleep(time.Millisecond)
		}
	}()
	for pid := range 200 {
		if err := WriteDaemonInfo(h, DaemonInfo{PID: pid}); err != nil {
			t.Errorf("write %d: %v", pid, err)
			break
		}
	}
	stop.Store(true)
	<-done
}
