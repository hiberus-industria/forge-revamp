package receiver

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/control"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/translate/signals"
)

func freePort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	must(t, err)
	defer func() { _ = l.Close() }()
	return portOf(t, l)
}

// waitFor espera a que se cumpla cond.
func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	for deadline := time.Now().Add(20 * time.Second); !cond(); time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("timeout: %s", what)
		}
	}
}

func TestRunServesUntilItIsTold(t *testing.T) {
	h := home.At(filepath.Join(t.TempDir(), "forge"))
	o := Options{Home: h, Version: "1.2.3", Port: freePort(t), Tools: signals.Tools()}
	for _, tc := range []struct {
		signal control.Kind
		want   error
	}{{control.Restart, ErrRestart}, {control.Stop, nil}} {
		done := make(chan error, 1)
		go func() { done <- Run(context.Background(), o) }()
		waitFor(t, "receiver up", func() bool {
			id, err := h.EnsureID()
			return err == nil && Probe(context.Background(), o.Port, id) == nil
		})
		if got := post(t, "http://127.0.0.1:"+strconv.Itoa(o.Port)+"/v1/logs", strings.NewReader(oneCall)); got != http.StatusOK {
			t.Fatalf("post: %d", got)
		}
		// Uno solo por centro, y no se rinde al instante.
		start := time.Now()
		second := o
		second.Port = freePort(t)
		if err := Run(context.Background(), second); err == nil || time.Since(start) < minLife {
			t.Fatalf("second receiver: %v after %s", err, time.Since(start))
		}
		b, err := os.ReadFile(h.ReceiverInfo())
		must(t, err)
		var info control.ReceiverInfo
		must(t, json.Unmarshal(b, &info))
		if info.PID != os.Getpid() || info.Version != "1.2.3" {
			t.Fatalf("info = %+v", info)
		}
		must(t, control.Send(h, tc.signal))
		if err := <-done; !errors.Is(err, tc.want) || (tc.want == nil && err != nil) {
			t.Fatalf("%s: %v", tc.signal, err)
		}
	}
	if n := len(readJournal(t, h.Telemetry())); n != 2 {
		t.Fatalf("%d lines", n)
	}
	// Solo crea lo suyo: ni README.md ni la base de datos.
	entries, err := os.ReadDir(h.Root())
	must(t, err)
	for _, e := range entries {
		if n := e.Name(); n != "telemetry" && n != "logs" && n != "state" {
			t.Errorf("unexpected %s", n)
		}
	}
	if _, err := os.Stat(h.StateDB()); err == nil {
		t.Error("the receiver must not open state.db")
	}
}

// Nadie de fuera del equipo puede escribir en el diario.
func TestListensOnlyOnThisMachine(t *testing.T) {
	l, err := listen(Own, 0)
	must(t, err)
	defer func() { _ = l.Close() }()
	if ip := l.Addr().(*net.TCPAddr).IP; !ip.IsLoopback() {
		t.Fatalf("listens on %s", ip)
	}
}

// Con el entorno de otro servicio, el descriptor 3 es cualquier cosa.
func TestTakesOnlyItsOwnSystemdSocket(t *testing.T) {
	me := strconv.Itoa(os.Getpid())
	for _, env := range [][2]string{{strconv.Itoa(os.Getppid()), "1"}, {me, "2"}, {me, ""}, {"", ""}} {
		t.Setenv("LISTEN_PID", env[0])
		t.Setenv("LISTEN_FDS", env[1])
		// El error de un descriptor que no es un puerto no vale: ya lo habría tocado.
		if l, err := listen(Systemd, 0); l != nil || !errors.Is(err, errNoSocket) {
			t.Fatalf("LISTEN_PID=%q LISTEN_FDS=%q: %v, %v", env[0], env[1], l, err)
		}
	}
}

// Una conexión reutilizada con un receptor que acaba de morir pierde el envío.
func TestDoesNotReuseConnections(t *testing.T) {
	l, err := listen(Own, 0)
	must(t, err)
	var open sync.WaitGroup
	srv := httpServer(http.NotFoundHandler(), slog.New(slog.DiscardHandler), &open)
	go func() { _ = srv.Serve(l) }()
	defer func() { _ = srv.Close() }()
	res, err := http.Get("http://" + l.Addr().String())
	must(t, err)
	_ = res.Body.Close()
	if !res.Close {
		t.Fatal("the answer must close the connection")
	}
	// Ni una que no envía nada se queda para siempre.
	if srv.ReadHeaderTimeout == 0 || srv.ReadTimeout == 0 {
		t.Fatal("a silent client must be dropped")
	}
}

// Un puerto ocupado no lo relanza en bucle: tarda en rendirse.
func TestRunWaitsBeforeGivingUp(t *testing.T) {
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	must(t, err)
	defer func() { _ = l.Close() }()
	start := time.Now()
	err = Run(context.Background(), Options{Home: home.At(t.TempDir()), Port: portOf(t, l)})
	if err == nil || time.Since(start) < minLife {
		t.Fatalf("%v after %s", err, time.Since(start))
	}
}

// Con el disco lleno de verdad (un tmpfs de 1 MiB en FORGE_SMALL_DISK) no se
// contesta 200; al liberar sitio, se vuelve a escribir sin líneas a medias.
func TestFullDisk(t *testing.T) {
	dir := os.Getenv("FORGE_SMALL_DISK")
	if dir == "" {
		t.Skip("FORGE_SMALL_DISK is not set")
	}
	h := home.At(filepath.Join(dir, "forge"))
	t.Cleanup(func() { _ = os.RemoveAll(h.Root()) })
	ctx, cancel := context.WithCancel(context.Background())
	o := Options{Home: h, Port: freePort(t), Tools: signals.Tools()}
	done := make(chan error, 1)
	go func() { done <- Run(ctx, o) }()
	t.Cleanup(func() {
		cancel()
		if err := <-done; err != nil {
			t.Error(err)
		}
	})
	var id string
	probe := func() error { return Probe(ctx, o.Port, id) }
	waitFor(t, "receiver up", func() bool {
		var err error
		id, err = h.EnsureID()
		return err == nil && probe() == nil
	})
	url := "http://127.0.0.1:" + strconv.Itoa(o.Port) + "/v1/logs"
	if got := post(t, url, strings.NewReader(oneCall)); got != http.StatusOK {
		t.Fatalf("post: %d", got)
	}
	// Se llena bloque a bloque, hasta que no cabe ni uno.
	ballast := filepath.Join(dir, "ballast")
	f, err := os.Create(ballast)
	must(t, err)
	for _, size := range []int{4096, 1} {
		for err = nil; err == nil; {
			_, err = f.Write(make([]byte, size))
		}
	}
	_ = f.Close()
	t.Cleanup(func() { _ = os.Remove(ballast) })
	accepted := 1
	waitFor(t, "a refused request", func() bool { // en el último bloque del diario aún caben unas líneas
		got := post(t, url, strings.NewReader(oneCall))
		if got == http.StatusOK {
			accepted++
		}
		return got == http.StatusServiceUnavailable
	})
	if err := probe(); !errors.Is(err, ErrNotWritable) {
		t.Fatalf("probe with a full disk: %v", err)
	}
	must(t, os.Remove(ballast))
	waitFor(t, "writable again", func() bool { return probe() == nil })
	if got := post(t, url, strings.NewReader(oneCall)); got != http.StatusOK {
		t.Fatalf("post after freeing space: %d", got)
	}
	if n := len(readJournal(t, h.Telemetry())); n != accepted+1 {
		t.Fatalf("%d lines, %d accepted", n, accepted+1)
	}
}
