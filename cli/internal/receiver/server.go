// Package receiver atiende el puerto de telemetría de este equipo: recibe por
// OTLP/HTTP en JSON lo que envían las herramientas de IA, deja lo que admite la
// lista blanca, lo escribe en el diario y entonces responde 200
// (12-telemetry.md § La idea). No hace nada más, para atender al instante, y no
// abre state.db: una base bloqueada lo dejaría sin arrancar.
//
// No nombra ninguna herramienta: sus tablas le llegan como dato
// (translate/signals).
package receiver

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net"
	"net/http"
	"runtime/debug"
	"sync"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/journal"
	"github.com/hiberus-industria/forge/cli/internal/translate/signals"
)

// maxBody es el tamaño máximo de un envío, también tras descomprimirlo.
const maxBody = 32 << 20

// server son las rutas del receptor.
type server struct {
	journal *journal.Writer
	tools   []signals.Tool
	// id es el de este ~/forge: con él contesta /healthz.
	id  string
	log *slog.Logger
	m   metrics

	// La última comprobación de que se puede escribir: escribe en el disco, y el
	// daemon la pide en cada pasada.
	mu        sync.Mutex
	checkedAt time.Time
	writable  bool
}

// writableFor es cuánto vale una comprobación de que se puede escribir.
const writableFor = 5 * time.Second

func (s *server) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/logs", s.ingest(decodeLogs))
	mux.HandleFunc("POST /v1/traces", s.ingest(decodeTraces))
	mux.HandleFunc("POST /v1/metrics", s.discard)
	mux.HandleFunc("POST /v1/folder", s.folder)
	mux.HandleFunc("GET /healthz", s.health)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rec := &statusWriter{ResponseWriter: w, body: r.Body, code: http.StatusOK}
		defer func() {
			// Una señal que rompe el receptor no se repite: con un 5xx, la
			// herramienta la enviaría otra vez.
			if p := recover(); p != nil {
				s.log.ErrorContext(r.Context(), "panic while handling a request", "route", r.Pattern, "type", fmt.Sprintf("%T", p), "stack", string(debug.Stack()))
				http.Error(rec, "bad signal", http.StatusBadRequest)
			}
			s.m.request(r.Context(), r.Pattern, rec.code)
		}()
		// Ninguna herramienta manda Origin; una página web, siempre que escribe. Para leer
		// no lo manda si hace que su propio nombre apunte a este equipo: se le ve en Host.
		if len(r.Header.Values("Origin")) > 0 || !isLocal(r.Host) {
			http.Error(rec, "browsers cannot use this port", http.StatusForbidden)
			return
		}
		mux.ServeHTTP(rec, r)
	})
}

// isLocal dice si la petición se dirige a este equipo por su nombre.
func isLocal(host string) bool {
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	return host == "localhost" || net.ParseIP(host).IsLoopback()
}

// ingest recibe señales: decodifica, filtra y no responde 200 hasta que están en
// el diario.
func (s *server) ingest(decode func([]byte) ([]signals.Raw, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, span := tracer().Start(r.Context(), "receiver.ingest")
		defer span.End()
		body, code := readBody(w, r)
		if code != http.StatusOK {
			http.Error(w, http.StatusText(code), code)
			return
		}
		raws, err := decode(body)
		if err != nil {
			// Sin el error: puede repetir parte de lo recibido.
			s.log.WarnContext(ctx, "discarded a request that is not OTLP", "route", r.Pattern, "bytes", len(body))
			http.Error(w, http.StatusText(http.StatusBadRequest), http.StatusBadRequest)
			return
		}
		var lines []journal.Line
		for _, raw := range raws {
			if l, ok := signals.Filter(s.tools, raw); ok {
				l.Origin = journal.Port
				lines = append(lines, l)
			}
		}
		if s.keep(ctx, w, lines) {
			s.m.signals(ctx, lines, len(raws)-len(lines))
		}
	}
}

// folder recibe el aviso de un hook: en qué carpeta trabaja una sesión.
func (s *server) folder(w http.ResponseWriter, r *http.Request) {
	ctx, span := tracer().Start(r.Context(), "receiver.folder")
	defer span.End()
	body, code := readBody(w, r)
	if code != http.StatusOK {
		http.Error(w, http.StatusText(code), code)
		return
	}
	var n signals.Notice
	err := json.Unmarshal(body, &n)
	l, ok := signals.Folder(s.tools, n)
	if err != nil || !ok {
		s.log.WarnContext(ctx, "discarded a folder notice", "bytes", len(body))
		http.Error(w, http.StatusText(http.StatusBadRequest), http.StatusBadRequest)
		return
	}
	l.Origin = journal.Port
	if s.keep(ctx, w, []journal.Line{l}) {
		s.m.signals(ctx, []journal.Line{l}, 0)
	}
}

// keep escribe lines en el diario y contesta: 200 solo si están en el disco.
func (s *server) keep(ctx context.Context, w http.ResponseWriter, lines []journal.Line) bool {
	if len(lines) > 0 {
		start := time.Now()
		err := s.journal.Append(lines)
		s.m.wrote(ctx, time.Since(start))
		if err != nil {
			s.log.ErrorContext(ctx, "cannot write the journal", "error", err)
			s.setWritable(false)
			http.Error(w, http.StatusText(http.StatusServiceUnavailable), http.StatusServiceUnavailable)
			return false
		}
	}
	reply(w, http.StatusOK, struct{}{})
	return true
}

// discard acepta las métricas sin mirarlas: ninguna herramienta debería enviarlas,
// y con un error las repetiría.
func (s *server) discard(w http.ResponseWriter, r *http.Request) {
	if code := checkHeaders(r); code != http.StatusOK {
		http.Error(w, http.StatusText(code), code)
		return
	}
	_, _ = io.Copy(io.Discard, http.MaxBytesReader(w, r.Body, maxBody))
	reply(w, http.StatusOK, struct{}{})
}

// Health es lo que contesta GET /healthz.
type Health struct {
	// Forge es el id del ~/forge al que pertenece el receptor.
	Forge string `json:"forge"`
	// Writable: puede escribir en el diario.
	Writable bool `json:"writable"`
}

func (s *server) health(w http.ResponseWriter, _ *http.Request) {
	h := Health{Forge: s.id, Writable: s.checkWritable()}
	code := http.StatusOK
	if !h.Writable {
		code = http.StatusServiceUnavailable
	}
	reply(w, code, h)
}

func (s *server) checkWritable() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if time.Since(s.checkedAt) < writableFor {
		return s.writable
	}
	err := s.journal.Writable()
	if err != nil {
		s.log.Error("the journal is not writable", "error", err)
	}
	s.checkedAt, s.writable = time.Now(), err == nil
	return s.writable
}

func (s *server) setWritable(ok bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.checkedAt, s.writable = time.Now(), ok
}

func reply(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v) // si el cliente ya se fue, no hay a quién decírselo
}

// checkHeaders comprueba que el envío es JSON y que se sabe descomprimir.
func checkHeaders(r *http.Request) int {
	if t, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || t != "application/json" {
		return http.StatusUnsupportedMediaType
	}
	switch r.Header.Get("Content-Encoding") {
	case "", "identity", "gzip":
		return http.StatusOK
	}
	return http.StatusUnsupportedMediaType
}

// readBody lee el cuerpo, descomprimido. Si no puede, el código con que responder.
func readBody(w http.ResponseWriter, r *http.Request) ([]byte, int) {
	if code := checkHeaders(r); code != http.StatusOK {
		return nil, code
	}
	var in io.Reader = http.MaxBytesReader(w, r.Body, maxBody)
	if r.Header.Get("Content-Encoding") == "gzip" {
		z, err := gzip.NewReader(in)
		if err != nil {
			return nil, http.StatusBadRequest
		}
		in = z
	}
	body, err := io.ReadAll(io.LimitReader(in, maxBody+1))
	if len(body) > maxBody || errors.As(err, new(*http.MaxBytesError)) {
		return nil, http.StatusRequestEntityTooLarge
	}
	if err != nil {
		return nil, http.StatusBadRequest
	}
	return body, http.StatusOK
}

// statusWriter recuerda el código de la respuesta, para la métrica. Antes de rechazar
// una petición lee lo que quede de su cuerpo: quien la envía lo escribe entero antes de
// mirar la respuesta, y si se corta a medias no la ve. El guardián la tomaría por un
// receptor caído, y guardaría y repetiría un envío que no se quiere.
type statusWriter struct {
	http.ResponseWriter
	body io.Reader
	code int
}

func (w *statusWriter) WriteHeader(code int) {
	w.code = code
	if code >= http.StatusBadRequest {
		_, _ = io.Copy(io.Discard, io.LimitReader(w.body, maxBody))
	}
	w.ResponseWriter.WriteHeader(code)
}
