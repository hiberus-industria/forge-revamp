package guard

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/receiver"
)

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// waitFor espera a que se cumpla cond.
func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	for end := time.Now().Add(45 * time.Second); !cond(); time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("timeout: %s", what)
		}
	}
}

// front pone un forwarder detrás de un puerto; behind es la dirección de un receptor
// de mentira.
func front(t *testing.T) (f *forwarder, url string) {
	t.Helper()
	f = newForwarder()
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	return f, srv.URL
}

func behind(t *testing.T, h http.HandlerFunc) (addr string) {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	return srv.Listener.Addr().String()
}

func send(t *testing.T, method, url string, body io.Reader) (code int, answer string) {
	t.Helper()
	req, err := http.NewRequest(method, url, body)
	must(t, err)
	res, err := http.DefaultClient.Do(req)
	must(t, err)
	defer func() { _ = res.Body.Close() }()
	b, err := io.ReadAll(res.Body)
	must(t, err)
	return res.StatusCode, string(b)
}

// El receptor decide con la petición entera, también con lo que solo manda un navegador.
func TestPassesTheRequestAsItIs(t *testing.T) {
	f, url := front(t)
	body := []byte{0x1f, 0x8b, 0, 1, 2}
	for method, code := range map[string]int{http.MethodPost: http.StatusForbidden, http.MethodGet: http.StatusFound} {
		var got *http.Request
		var gotBody []byte
		f.setTarget(behind(t, func(w http.ResponseWriter, r *http.Request) {
			got = r
			gotBody, _ = io.ReadAll(r.Body)
			w.Header().Set("Content-Type", "text/x")
			w.Header().Set("Location", "/elsewhere")
			w.WriteHeader(code)
			_, _ = w.Write([]byte("no"))
		}))
		req, err := http.NewRequest(method, url+"/v1/a%2Fb?x=1&y=%20", bytes.NewReader(body))
		must(t, err)
		req.Host = "evil.example"
		req.Header = http.Header{"Origin": {"https://evil.example"}, "Content-Encoding": {"gzip"}, "Content-Type": {"application/json"}, "X-Two": {"a", "b"}}
		res, err := http.DefaultTransport.RoundTrip(req) // sin seguir redirecciones
		must(t, err)
		answer, _ := io.ReadAll(res.Body)
		_ = res.Body.Close()
		if res.StatusCode != code || string(answer) != "no" || res.Header.Get("Content-Type") != "text/x" {
			t.Errorf("%s: answer %d %q %q", method, res.StatusCode, answer, res.Header)
		}
		if got.Method != method || got.Host != "evil.example" || got.RequestURI != "/v1/a%2Fb?x=1&y=%20" {
			t.Errorf("%s: got %s %s %s", method, got.Method, got.Host, got.RequestURI)
		}
		for k, v := range req.Header {
			if strings.Join(got.Header[k], ",") != strings.Join(v, ",") {
				t.Errorf("%s: header %s = %q", method, k, got.Header[k])
			}
		}
		if method == http.MethodPost && !bytes.Equal(gotBody, body) {
			t.Errorf("body = %q", gotBody)
		}
	}
}

// Sin receptor, o con uno que no puede escribir, el envío espera en memoria, y la
// herramienta no espera por él. También si la herramienta se va.
func TestKeepsTheSignalUntilItIsStored(t *testing.T) {
	f, url := front(t)
	start := time.Now()
	if code, answer := send(t, http.MethodPost, url, strings.NewReader("1")); code != http.StatusOK || answer != "{}" {
		t.Fatalf("status %d %q", code, answer)
	}
	if d := time.Since(start); d < patience || d > 2*patience {
		t.Fatalf("answered after %s", d)
	}
	c, err := net.Dial("tcp", strings.TrimPrefix(url, "http://"))
	must(t, err)
	_, err = c.Write([]byte("POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 1\r\n\r\n2"))
	must(t, err)
	_ = c.(*net.TCPConn).CloseWrite()
	waitFor(t, "both in memory", func() bool { f.mu.Lock(); defer f.mu.Unlock(); return f.held == 2*(perRequest+1) })
	_ = c.Close()

	var tries, sum atomic.Int64
	f.setTarget(behind(t, func(w http.ResponseWriter, r *http.Request) {
		if tries.Add(1) <= 6 { // disco lleno
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		b, _ := io.ReadAll(r.Body)
		n, _ := strconv.Atoi(string(b))
		sum.Add(int64(n))
	}))
	waitFor(t, "everything delivered", f.empty)
	if sum.Load() != 3 || tries.Load() != 8 {
		t.Fatalf("sum %d in %d tries, want each one stored once", sum.Load(), tries.Load())
	}
}

// Si el receptor muere, lo que estaba a medias va al siguiente.
func TestDeliversToTheNextReceiver(t *testing.T) {
	f, url := front(t)
	dead, err := net.Listen("tcp", "127.0.0.1:0")
	must(t, err)
	var tries atomic.Int64
	go func() {
		for {
			c, err := dead.Accept()
			if err != nil {
				return
			}
			_ = c.Close() // acepta y se corta
			tries.Add(1)
		}
	}()
	defer func() { _ = dead.Close() }()
	f.setTarget(dead.Addr().String())
	send(t, http.MethodPost, url, strings.NewReader("1"))
	// Tras tantos intentos la espera ya es larga; con uno nuevo no se agota.
	waitFor(t, "a few tries", func() bool { return tries.Load() == 8 })
	start := time.Now()
	f.setTarget("")
	f.setTarget(behind(t, func(http.ResponseWriter, *http.Request) {}))
	waitFor(t, "delivered", f.empty)
	if d := time.Since(start); d > retryFirst<<6 {
		t.Fatalf("delivered after %s", d)
	}
}

// Lo que el receptor rechaza no se guarda ni se repite, por grande que sea: si no, una
// página web llenaría la memoria.
func TestDropsWhatTheReceiverRejects(t *testing.T) {
	h := home.At(t.TempDir())
	must(t, h.Ensure())
	f, url := front(t)
	ctx, stop := context.WithCancel(t.Context())
	done := make(chan error, 1)
	ready := make(chan struct{})
	go func() {
		done <- receiver.Run(ctx, receiver.Options{Home: h, Version: "test", Socket: receiver.Guard, Ready: func(addr string) error {
			f.setTarget(addr)
			close(ready)
			return nil
		}})
	}()
	defer func() { stop(); must(t, <-done) }()
	<-ready
	junk := bytes.Repeat([]byte("x"), 5<<20)
	for range 10 { // el corte no pasaba siempre
		for want, header := range map[int][2]string{
			http.StatusForbidden: {"Origin", "https://evil.example"}, http.StatusUnsupportedMediaType: {"Content-Type", "text/plain"},
		} {
			req, err := http.NewRequest(http.MethodPost, url+"/v1/logs", bytes.NewReader(junk))
			must(t, err)
			req.Header.Set(header[0], header[1])
			res, err := http.DefaultClient.Do(req)
			must(t, err)
			_ = res.Body.Close()
			if res.StatusCode != want || !f.empty() {
				t.Fatalf("status %d, want %d; memory empty %v", res.StatusCode, want, f.empty())
			}
		}
	}
}

// Lo acumulado no ahoga al receptor que vuelve.
func TestDeliversAFewAtATime(t *testing.T) {
	f, url := front(t)
	const total = 60
	for range total {
		go func() {
			res, err := http.Post(url, "application/json", strings.NewReader("{}"))
			if err == nil {
				_ = res.Body.Close()
			}
		}()
	}
	waitFor(t, "all in memory", func() bool { f.mu.Lock(); defer f.mu.Unlock(); return f.held == total*(perRequest+2) })
	var now, stored atomic.Int64
	var crowded atomic.Bool
	f.setTarget(behind(t, func(http.ResponseWriter, *http.Request) {
		n := now.Add(1)
		defer now.Add(-1)
		if n > deliveries {
			crowded.Store(true)
		}
		time.Sleep(5 * time.Millisecond)
		stored.Add(1)
	}))
	waitFor(t, "all delivered", f.empty)
	if stored.Load() != total || crowded.Load() {
		t.Fatalf("%d stored, too many at a time: %v", stored.Load(), crowded.Load())
	}
}

func TestMemoryHasALimit(t *testing.T) {
	f, url := front(t)
	f.setTarget(behind(t, func(http.ResponseWriter, *http.Request) {}))
	if !f.hold(maxPending - perRequest - 10) {
		t.Fatal("no room")
	}
	for _, tc := range []struct {
		body io.Reader
		want int
	}{
		{strings.NewReader("0123456789"), http.StatusOK},
		{strings.NewReader("0123456789+"), http.StatusServiceUnavailable},
		// Sin decir cuánto ocupan.
		{io.MultiReader(strings.NewReader("0123456789")), http.StatusOK},
		{io.MultiReader(strings.NewReader("0123456789+")), http.StatusServiceUnavailable},
	} {
		if code, _ := send(t, http.MethodPost, url, tc.body); code != tc.want {
			t.Errorf("status %d, want %d", code, tc.want)
		}
	}
	f.release(maxPending - perRequest - 10)
	for name, body := range map[string]io.Reader{
		"declared": bytes.NewReader(make([]byte, maxBody+1)), "chunked": io.MultiReader(bytes.NewReader(make([]byte, maxBody+1))),
	} {
		req, err := http.NewRequest(http.MethodPost, url, body)
		must(t, err)
		// El servidor puede cortar sin leer el resto: vale cualquiera de las dos cosas.
		if res, err := http.DefaultClient.Do(req); err == nil {
			if res.StatusCode != http.StatusRequestEntityTooLarge {
				t.Errorf("%s: status %d", name, res.StatusCode)
			}
			_ = res.Body.Close()
		}
	}
	// Uno que no cabría ni vacía la memoria: no es falta de sitio, y repetirlo no sirve.
	c, err := net.Dial("tcp", strings.TrimPrefix(url, "http://"))
	must(t, err)
	defer func() { _ = c.Close() }()
	_, err = fmt.Fprintf(c, "POST / HTTP/1.1\r\nHost: x\r\nContent-Length: %d\r\n\r\n", maxPending+1)
	must(t, err)
	res, err := http.ReadResponse(bufio.NewReader(c), nil)
	must(t, err)
	_ = res.Body.Close()
	if res.StatusCode != http.StatusRequestEntityTooLarge {
		t.Errorf("huge: status %d", res.StatusCode)
	}
	waitFor(t, "all the memory back", f.empty)
}

// Un envío que no dice cuánto ocupa solo aparta lo que ha llegado: muchos pequeños a la
// vez caben de sobra.
func TestManySignalsOfUnknownSize(t *testing.T) {
	f, url := front(t)
	f.setTarget(behind(t, func(http.ResponseWriter, *http.Request) {}))
	const total, half = 50, 10 << 10
	bodies, codes := make([]*io.PipeWriter, total), make(chan int, total)
	for i := range bodies {
		r, w := io.Pipe()
		bodies[i] = w
		t.Cleanup(func() { _ = w.Close() }) // si algo falla, que el servidor pueda cerrar
		go func() {
			res, err := http.Post(url, "application/json", r)
			if err != nil {
				_ = r.CloseWithError(err)
				codes <- 0
				return
			}
			_ = res.Body.Close()
			_ = r.Close()
			codes <- res.StatusCode
		}()
		go func() { _, _ = w.Write(make([]byte, half)) }()
	}
	waitFor(t, "all of them half read", func() bool {
		f.mu.Lock()
		defer f.mu.Unlock()
		return f.held == total*(perRequest+half)
	})
	for _, w := range bodies {
		go func() { _, _ = w.Write(make([]byte, half)); _ = w.Close() }()
	}
	for range total {
		if code := <-codes; code != http.StatusOK {
			t.Fatalf("status %d", code)
		}
	}
	waitFor(t, "all the memory back", f.empty)
}

// El guardián no contesta por el receptor.
func TestHealthIsTheReceivers(t *testing.T) {
	f, url := front(t)
	port, err := strconv.Atoi(url[strings.LastIndex(url, ":")+1:])
	must(t, err)
	probe := func() error { return receiver.Probe(t.Context(), port, "me") }

	if code, body := send(t, http.MethodGet, url+"/healthz", nil); code != http.StatusServiceUnavailable || body != "{}" {
		t.Fatalf("without a receiver: %d %s", code, body)
	}
	if err := probe(); !errors.Is(err, receiver.ErrSilent) {
		t.Fatalf("probe = %v", err)
	}
	f.setTarget("127.0.0.1:1") // acaba de morir
	if code, body := send(t, http.MethodGet, url+"/healthz", nil); code != http.StatusServiceUnavailable || body != "{}" {
		t.Fatalf("dead receiver: %d %s", code, body)
	}
	last := f.last
	f.setTarget(behind(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(`{"forge":"me","writable":true}`)) }))
	must(t, probe())
	if f.last != last {
		t.Error("the daemon's own question is not a signal")
	}
	release := make(chan struct{})
	defer close(release)
	f.setTarget(behind(t, func(http.ResponseWriter, *http.Request) { <-release }))
	start := time.Now()
	if err := probe(); !errors.Is(err, receiver.ErrSilent) || time.Since(start) > 2*patience {
		t.Fatalf("stuck receiver: %v after %s", err, time.Since(start))
	}
}

func TestQuiet(t *testing.T) {
	f, url := front(t)
	f.setTarget(behind(t, func(http.ResponseWriter, *http.Request) {}))
	f.last = time.Now().Add(-time.Hour)
	if !f.quiet(time.Minute) {
		t.Fatal("nothing for an hour")
	}
	send(t, http.MethodGet, url, nil)
	if !f.quiet(time.Minute) {
		t.Fatal("a GET is not a signal")
	}
	send(t, http.MethodPost, url, strings.NewReader("{}"))
	waitFor(t, "delivered", f.empty)
	if f.quiet(time.Minute) {
		t.Fatal("a signal has just arrived")
	}
	if !f.hold(1) || f.quiet(0) {
		t.Fatal("something is still in memory")
	}
}
