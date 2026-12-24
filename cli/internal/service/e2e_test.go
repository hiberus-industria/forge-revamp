//go:build !windows

package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/config"
	"github.com/hiberus-industria/forge/cli/internal/control"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/receiver"
)

// El receptor de verdad, con launchd o systemd de verdad (P4.1a). Con
// FORGE_SERVICE_E2E=1, en la CI o en un contenedor: usa un nombre propio
// (ReceiverName) y no toca un Forge instalado, pero sí el gestor de servicios de
// quien lo lanza.
func TestReceiverServiceEndToEnd(t *testing.T) {
	if os.Getenv("FORGE_SERVICE_E2E") == "" {
		t.Skip("FORGE_SERVICE_E2E is not set")
	}
	ctx := context.Background()
	dir := t.TempDir()
	exe, next := filepath.Join(dir, "forge"), filepath.Join(dir, "next")
	buildForge(t, "1.0.0", exe)
	buildForge(t, "2.0.0", next)
	h := home.At(filepath.Join(dir, "home"))
	check(t, h.Ensure())
	port := freePort(t)
	check(t, config.SaveTelemetryPort(h.Config(), port))
	e, err := DefaultEnv(h)
	check(t, err)
	e.Exe, e.ReceiverName = exe, fmt.Sprintf("forge-viability-e2e-%d", os.Getpid())
	t.Cleanup(func() {
		if err := UninstallReceiver(ctx, e); err != nil {
			t.Error(err)
		}
		if t.Failed() {
			logs, _ := filepath.Glob(filepath.Join(h.Logs(), "receiver*"))
			for _, l := range logs {
				t.Logf("%s:\n%s", l, read(t, l))
			}
		}
	})
	check(t, InstallReceiver(ctx, e))
	id, err := h.EnsureID()
	check(t, err)
	attends := func() bool { return receiver.Probe(ctx, port, id) == nil }

	tr := sendAlways(port)
	for range 5 {
		was := receiverInfo(t, h)
		check(t, syscall.Kill(was.PID, syscall.SIGKILL))
		eventually(t, "a new receiver after kill -9", func() bool { return receiverInfo(t, h).PID != was.PID && attends() })
	}
	// Lo que estaba a medias al matarlo se corta, y la herramienta lo repite.
	if cut := tr.report(t, "kill -9"); cut > 5 {
		t.Errorf("%d requests cut by 5 kills", cut)
	}

	// Lo que hace forge update: el binario nuevo en su sitio y la señal de reinicio.
	was := receiverInfo(t, h)
	check(t, os.Rename(next, exe))
	check(t, control.Send(h, control.Restart))
	eventually(t, "the new version", func() bool { return receiverInfo(t, h).Version == "2.0.0" && attends() })
	if now := receiverInfo(t, h); now.PID != was.PID {
		t.Errorf("pid %d, want the same process (%d)", now.PID, was.PID)
	}
	if cut := tr.report(t, "update"); cut != 0 {
		t.Errorf("the relay cut %d requests", cut)
	}

	was = receiverInfo(t, h)
	check(t, InstallReceiver(ctx, e))
	if now := receiverInfo(t, h); now != was {
		t.Errorf("reinstalling without changes touched the receiver: %+v, was %+v", now, was)
	}
	if cut := tr.report(t, "reinstall"); cut != 0 {
		t.Errorf("reinstalling cut %d requests", cut)
	}
	sent := tr.stop()
	if n := journalLines(t, h); n < sent {
		t.Errorf("%d lines, %d requests answered", n, sent)
	}

	// Atascado más de lo que espera Probe: reinstalar sin cambios no corta lo que
	// aguarda en la cola del puerto.
	was = receiverInfo(t, h)
	check(t, syscall.Kill(was.PID, syscall.SIGSTOP))
	time.AfterFunc(4*time.Second, func() { _ = syscall.Kill(was.PID, syscall.SIGCONT) })
	answered := make(chan error, 1)
	go func() { answered <- postSignal(port) }()
	check(t, InstallReceiver(ctx, e))
	check(t, <-answered)
	if now := receiverInfo(t, h); now != was {
		t.Errorf("reinstalling with a stuck receiver touched it: %+v, was %+v", now, was)
	}

	// Un receptor que falla siempre al arrancar no cierra el puerto.
	starts := filepath.Join(dir, "starts")
	good := filepath.Join(dir, "good")
	check(t, os.Rename(exe, good))
	check(t, os.WriteFile(exe, []byte("#!/bin/sh\necho >> '"+starts+"'\nexit 1\n"), 0o755))
	check(t, syscall.Kill(receiverInfo(t, h).PID, syscall.SIGKILL))
	// Nadie las atiende y se quedan en la cola del puerto: en macOS caben 128, y con ella
	// llena la siguiente no se rechaza, espera.
	for end := time.Now().Add(30 * time.Second); time.Now().Before(end); time.Sleep(500 * time.Millisecond) {
		c, err := net.DialTimeout("tcp4", fmt.Sprintf("127.0.0.1:%d", port), time.Second)
		if err != nil {
			t.Fatalf("the port closed: %v", err)
		}
		_ = c.Close()
	}
	b, _ := os.ReadFile(starts)
	// Más de 20 seguidos es lo que cerraría el puerto con los límites por defecto de
	// systemd. Cientos por segundo sería un bucle; launchd no lo frena.
	n := bytes.Count(b, []byte("\n"))
	t.Logf("%d failed starts in 30 s", n)
	if n < 20 || (n > 300 && runtime.GOOS != "darwin") {
		t.Errorf("%d failed starts", n)
	}
	// Y al arreglarlo vuelve solo.
	check(t, os.Rename(good, exe))
	eventually(t, "the fixed receiver", attends)

	// Con las definiciones borradas a mano el servicio sigue en marcha: se puede
	// reinstalar y desinstalar, y no queda nada suyo.
	defs := e.holder(port).defs
	forget := func() {
		for _, d := range defs {
			check(t, os.Remove(d.path))
		}
	}
	forget()
	check(t, InstallReceiver(ctx, e))
	forget()
	check(t, UninstallReceiver(ctx, e))
	eventually(t, "the port closed", func() bool { return errors.Is(receiver.Probe(ctx, port, id), receiver.ErrClosed) })
	nothingLeft(t, e)
	check(t, InstallReceiver(ctx, e))
	check(t, UninstallReceiver(ctx, e))
	nothingLeft(t, e)
}

// nothingLeft: ni las definiciones ni los enlaces que crea systemctl enable.
func nothingLeft(t *testing.T, e Env) {
	t.Helper()
	dir := filepath.Dir(e.holder(0).defs[0].path)
	for _, pattern := range []string{"*", "*.wants/*"} {
		files, err := filepath.Glob(filepath.Join(dir, pattern))
		check(t, err)
		for _, f := range files {
			if strings.HasPrefix(filepath.Base(f), e.ReceiverName) {
				t.Errorf("left behind: %s", f)
			}
		}
	}
}

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func eventually(t *testing.T, what string, cond func() bool) {
	t.Helper()
	for end := time.Now().Add(30 * time.Second); !cond(); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("timeout: %s", what)
		}
	}
}

func buildForge(t *testing.T, version, out string) {
	t.Helper()
	c := exec.Command("go", "build", "-ldflags", "-X main.version="+version, "-o", out, "github.com/hiberus-industria/forge/cli/cmd/forge")
	if b, err := c.CombinedOutput(); err != nil {
		t.Fatalf("go build: %v\n%s", err, b)
	}
}

func freePort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	check(t, err)
	defer func() { _ = l.Close() }()
	return l.Addr().(*net.TCPAddr).Port
}

func receiverInfo(t *testing.T, h home.Home) control.ReceiverInfo {
	t.Helper()
	var info control.ReceiverInfo
	check(t, json.Unmarshal([]byte(read(t, h.ReceiverInfo())), &info))
	return info
}

func journalLines(t *testing.T, h home.Home) int {
	t.Helper()
	files, _ := filepath.Glob(filepath.Join(h.Telemetry(), "*.receiver.jsonl"))
	n := 0
	for _, f := range files {
		n += strings.Count(read(t, f), "\n")
	}
	return n
}

// traffic envía una señal cada 50 ms, como una herramienta: si se corta, la repite
// una vez. Mide lo que tarda cada una.
type traffic struct {
	mu        sync.Mutex
	sent, cut int
	worst     time.Duration
	errs      []error
	cancel    context.CancelFunc
	done      chan struct{}
}

func sendAlways(port int) *traffic {
	ctx, cancel := context.WithCancel(context.Background())
	tr := &traffic{cancel: cancel, done: make(chan struct{})}
	go func() {
		defer close(tr.done)
		for ctx.Err() == nil {
			start := time.Now()
			err := postSignal(port)
			again := err != nil && !refused(err)
			if again {
				err = postSignal(port)
			}
			tr.mu.Lock()
			tr.worst = max(tr.worst, time.Since(start))
			if again {
				tr.cut++
			}
			if err != nil {
				tr.errs = append(tr.errs, err)
			} else {
				tr.sent++
			}
			tr.mu.Unlock()
			time.Sleep(50 * time.Millisecond)
		}
	}()
	return tr
}

func postSignal(port int) error {
	const body = `{"resourceLogs":[{"scopeLogs":[{"logRecords":[{"attributes":[{"key":"event.name","value":{"stringValue":"api_request"}}]}]}]}]}`
	client := &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{DisableKeepAlives: true}}
	res, err := client.Post(fmt.Sprintf("http://127.0.0.1:%d/v1/logs", port), "application/json", strings.NewReader(body))
	if err != nil {
		return err
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return errors.New(res.Status)
	}
	return nil
}

// refused: el puerto estaba cerrado. Es lo que no puede pasar nunca.
func refused(err error) bool {
	var op *net.OpError
	return errors.As(err, &op) && op.Op == "dial"
}

// report comprueba lo enviado desde la vez anterior: nada perdido, y ninguna espera
// de 2 s, lo que aguanta una herramienta que se cierra. Devuelve las que se cortaron.
func (tr *traffic) report(t *testing.T, what string) int {
	t.Helper()
	tr.mu.Lock()
	defer tr.mu.Unlock()
	cut := tr.cut
	t.Logf("%s: longest wait %s, %d cut", what, tr.worst.Round(time.Millisecond), cut)
	if tr.worst >= 2*time.Second {
		t.Errorf("%s: a request waited %s", what, tr.worst)
	}
	for _, err := range tr.errs {
		t.Errorf("%s: lost: %v", what, err)
	}
	tr.worst, tr.errs, tr.cut = 0, nil, 0
	return cut
}

// stop deja de enviar y devuelve cuántas se contestaron.
func (tr *traffic) stop() int {
	tr.cancel()
	<-tr.done
	return tr.sent
}
