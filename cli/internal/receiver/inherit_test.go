//go:build !windows

package receiver

import (
	"context"
	"errors"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/control"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/translate/signals"
)

// receiverHelper hace de este binario de pruebas un receptor lanzado por systemd,
// que se re-ejecuta como el comando de verdad.
const receiverHelper = "FORGE_TEST_RECEIVER"

func TestMain(m *testing.M) {
	dir := os.Getenv(receiverHelper)
	if dir == "" {
		os.Exit(m.Run())
	}
	_ = os.Setenv("LISTEN_PID", strconv.Itoa(os.Getpid()))
	_ = os.Setenv("LISTEN_FDS", "1")
	// Si algo soltara el descriptor heredado, el recolector lo cerraría.
	go func() {
		for {
			runtime.GC()
			time.Sleep(20 * time.Millisecond)
		}
	}()
	err := Run(context.Background(), Options{Home: home.At(dir), Socket: Systemd, Tools: signals.Tools()})
	if errors.Is(err, ErrRestart) {
		err = syscall.Exec(os.Args[0], os.Args, os.Environ())
	}
	if err != nil {
		os.Exit(1)
	}
	os.Exit(0)
}

// Con el puerto en manos de otro, ni relevar el receptor ni matarlo pierde un envío.
func TestTheInheritedPortOutlivesTheReceiver(t *testing.T) {
	h := home.At(filepath.Join(t.TempDir(), "forge"))
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	must(t, err)
	port, err := l.(*net.TCPListener).File()
	must(t, err)
	url := "http://" + l.Addr().String() + "/v1/logs"
	must(t, l.Close()) // queda solo el descriptor, que nadie más atiende
	start := func() *exec.Cmd {
		c := exec.Command(os.Args[0], "-test.run=^$")
		c.Env = append(os.Environ(), receiverHelper+"="+h.Root())
		c.ExtraFiles = []*os.File{port} // será el 3
		must(t, c.Start())
		return c
	}
	proc := start()
	t.Cleanup(func() { _ = proc.Process.Kill(); _ = proc.Wait() })
	started := func() string { b, _ := os.ReadFile(h.ReceiverInfo()); return string(b) }
	waitFor(t, "receiver up", func() bool { return started() != "" })

	var sent atomic.Int64
	ctx, stop := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		client := &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{DisableKeepAlives: true}}
		for ctx.Err() == nil {
			res, err := client.Post(url, "application/json", strings.NewReader(oneCall))
			if err != nil {
				t.Errorf("a request was lost: %v", err)
				return
			}
			_ = res.Body.Close()
			if res.StatusCode != http.StatusOK {
				t.Errorf("status %d", res.StatusCode)
				return
			}
			sent.Add(1)
		}
	}()
	more := func() {
		t.Helper()
		was := sent.Load()
		waitFor(t, "requests answered", func() bool { return sent.Load() > was+5 || t.Failed() })
	}
	more()
	for range 2 {
		was := started()
		must(t, control.Send(h, control.Restart))
		waitFor(t, "relay", func() bool { return started() != was })
		more()
	}
	if !strings.Contains(started(), `"pid":`+strconv.Itoa(proc.Process.Pid)+",") {
		t.Fatalf("the relay must keep the process: %s, pid %d", started(), proc.Process.Pid)
	}
	stop()
	<-done

	// Muerto sin avisar: lo que llega mientras tanto espera en la cola.
	must(t, proc.Process.Kill())
	_ = proc.Wait()
	answered := make(chan int, 1)
	go func() { answered <- post(t, url, strings.NewReader(oneCall)) }()
	proc = start()
	if got := <-answered; got != http.StatusOK {
		t.Fatalf("status %d", got)
	}
	if got, want := int64(len(readJournal(t, h.Telemetry()))), sent.Load()+1; got != want {
		t.Fatalf("%d lines, %d sent", got, want)
	}
	must(t, port.Close())
}
