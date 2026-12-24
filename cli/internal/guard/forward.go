package guard

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sync"
	"time"
)

const (
	// maxBody es el tamaño máximo de un envío, el mismo que admite el receptor.
	maxBody = 32 << 20
	// maxPending es lo que se guarda en memoria como mucho. Con el receptor roto
	// durante días y una herramienta que envía también en reposo, crecería sin fin.
	maxPending = 256 << 20
	// perRequest es lo que ocupa una petición además de su cuerpo: muchas pequeñas
	// también llenan la memoria.
	perRequest = 16 << 10
	// patience es lo que espera una herramienta la respuesta.
	patience = time.Second
	// deliveryTimeout es el plazo de cada intento de entrega.
	deliveryTimeout = 10 * time.Second
	// deliveries son las entregas a la vez: lo acumulado no ahoga al receptor que vuelve.
	deliveries = 16
	// La espera entre intentos se dobla, para no martillear un disco lleno.
	retryFirst, retryLast = 20 * time.Millisecond, 5 * time.Second
)

// forwarder acepta las peticiones, tiene los envíos en memoria y se los entrega al
// receptor cuando está. No mira qué llevan ni a qué ruta van: pasa la petición tal
// cual, con todas sus cabeceras, y decide el receptor.
type forwarder struct {
	transport *http.Transport
	slots     chan struct{}

	mu   sync.Mutex
	addr string        // la del receptor; vacía si no hay
	move chan struct{} // se cierra cuando cambia addr
	held int64         // bytes en memoria
	last time.Time     // último envío
}

func newForwarder() *forwarder {
	return &forwarder{
		transport: &http.Transport{DisableKeepAlives: true, DisableCompression: true},
		slots:     make(chan struct{}, deliveries), move: make(chan struct{}), last: time.Now(),
	}
}

// setTarget dice dónde atiende el receptor (vacío: no hay).
func (f *forwarder) setTarget(addr string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.addr = addr
	close(f.move)
	f.move = make(chan struct{})
}

func (f *forwarder) target() (addr string, move <-chan struct{}) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.addr, f.move
}

// hold aparta sitio en memoria; false si no queda. release lo devuelve.
func (f *forwarder) hold(n int64) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.held+n > maxPending {
		return false
	}
	f.held += n
	return true
}

func (f *forwarder) release(n int64) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.held -= n
}

// empty dice si no queda nada por entregar.
func (f *forwarder) empty() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.held == 0
}

// quiet dice si no queda nada por entregar y hace al menos d del último envío.
func (f *forwarder) quiet(d time.Duration) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.held == 0 && time.Since(f.last) >= d
}

func (f *forwarder) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		f.pass(w, r)
		return
	}
	f.mu.Lock()
	f.last = time.Now()
	f.mu.Unlock()
	body, held, err := f.read(w, r)
	if err != nil {
		f.release(held)
		code := http.StatusBadRequest
		switch {
		case errors.Is(err, errNoRoom):
			code = http.StatusServiceUnavailable
		case errors.As(err, new(*http.MaxBytesError)):
			code = http.StatusRequestEntityTooLarge
		}
		answer{code: code}.write(w)
		return
	}

	done := make(chan answer, 1)
	req := requestOf(r, body)
	go func() {
		a := f.deliver(req)
		f.release(held)
		done <- a
	}()
	select {
	case a := <-done:
		a.write(w)
	case <-time.After(patience): // sigue en memoria: la herramienta no espera al receptor
		answer{code: http.StatusOK}.write(w)
	}
}

var errNoRoom = errors.New("no room in memory")

// read lee el cuerpo de un envío. held es el sitio que ha apartado, también si falla: de
// una vez si el envío dice cuánto ocupa y, si no, según llega.
func (f *forwarder) read(w http.ResponseWriter, r *http.Request) (body []byte, held int64, err error) {
	if r.ContentLength > maxBody {
		return nil, 0, &http.MaxBytesError{Limit: maxBody}
	}
	size := perRequest + max(r.ContentLength, 0)
	if !f.hold(size) {
		return nil, 0, errNoRoom
	}
	room := &room{f: f, held: size}
	in := io.Reader(http.MaxBytesReader(w, r.Body, maxBody))
	if r.ContentLength < 0 {
		in = io.TeeReader(in, room)
	}
	if body, err = io.ReadAll(in); err != nil {
		return nil, room.held, fmt.Errorf("read signal: %w", err)
	}
	return body, room.held, nil
}

// room aparta el sitio de lo que le llega.
type room struct {
	f    *forwarder
	held int64
}

func (r *room) Write(p []byte) (int, error) {
	n := int64(len(p))
	if !r.f.hold(n) {
		return 0, errNoRoom
	}
	r.held += n
	return len(p), nil
}

// pass pasa lo que no es un envío (GET /healthz). El guardián no contesta por el
// receptor: aceptar la conexión no quiere decir que el puerto atienda.
func (f *forwarder) pass(w http.ResponseWriter, r *http.Request) {
	a := answer{code: http.StatusServiceUnavailable}
	addr, _ := f.target()
	if got, err := f.send(requestOf(r, nil), addr, patience); err == nil {
		a = got
	}
	a.write(w)
}

// deliver entrega un envío y lo repite hasta que el receptor lo guarda o lo rechaza.
func (f *forwarder) deliver(r request) answer {
	wait := retryFirst
	for {
		addr, move := f.target() // sin receptor, el intento falla al momento
		f.slots <- struct{}{}
		a, err := f.send(r, addr, deliveryTimeout)
		<-f.slots
		if err == nil && a.code < http.StatusInternalServerError {
			return a
		}
		select {
		case <-move: // uno nuevo: se prueba ya
		case <-time.After(wait):
			wait = min(wait*2, retryLast)
		}
	}
}

// request es una petición sin nada de la conexión por la que llegó, que puede haberse
// cerrado cuando se entrega.
type request struct {
	method, host string
	header       http.Header
	url          url.URL
	body         []byte
}

func requestOf(r *http.Request, body []byte) request {
	return request{
		method: r.Method, host: r.Host, header: r.Header, body: body,
		url: url.URL{Scheme: "http", Path: r.URL.Path, RawPath: r.URL.RawPath, RawQuery: r.URL.RawQuery},
	}
}

// send hace la petición r al receptor que atiende en addr.
func (f *forwarder) send(r request, addr string, timeout time.Duration) (answer, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	r.url.Host = addr
	out := (&http.Request{
		Method: r.method, Host: r.host, Header: r.header, URL: &r.url,
		Body: io.NopCloser(bytes.NewReader(r.body)), ContentLength: int64(len(r.body)),
	}).WithContext(ctx)
	res, err := f.transport.RoundTrip(out) // sin http.Client: una redirección es una respuesta más
	if err != nil {
		return answer{}, fmt.Errorf("deliver: %w", err)
	}
	defer func() { _ = res.Body.Close() }()
	b, err := io.ReadAll(io.LimitReader(res.Body, 4<<10)) // el receptor contesta unos bytes
	if err != nil {
		return answer{}, fmt.Errorf("read answer: %w", err)
	}
	return answer{code: res.StatusCode, contentType: res.Header.Get("Content-Type"), body: b}, nil
}

// answer es una respuesta: la del receptor o, sin él, un código y nada más.
type answer struct {
	code        int
	contentType string
	body        []byte
}

func (a answer) write(w http.ResponseWriter) {
	if a.body == nil {
		a.contentType, a.body = "application/json", []byte("{}")
	}
	w.Header().Set("Content-Type", a.contentType)
	w.WriteHeader(a.code)
	_, _ = w.Write(a.body) // si el cliente ya se fue, no hay a quién decírselo
}
