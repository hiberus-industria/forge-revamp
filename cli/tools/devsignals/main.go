// Devsignals envía al receptor de desarrollo las señales de una sesión inventada de
// Claude Code: el aviso de su carpeta y, cada poco, una llamada. Lo lanza make dev para
// ver el camino entero, del receptor a la SPA, sin gastar.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/config"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/hook"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/translate/signals"
)

func main() {
	every := flag.Duration("every", 30*time.Second, "tiempo entre llamadas")
	flag.Parse()
	if err := run(*every); err != nil {
		slog.Error("devsignals", "error", err)
		os.Exit(1)
	}
}

func run(every time.Duration) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	h, err := home.Default()
	if err != nil {
		return err
	}
	cfg, err := config.Load(h.Config())
	if err != nil {
		return err
	}
	folder, err := os.Getwd() // el repo de quien desarrolla: así tiene repo y rama
	if err != nil {
		return fmt.Errorf("working directory: %w", err)
	}
	s := newSession(cfg.TelemetryPort(service.IsWSL()), folder)
	for {
		if err := s.call(ctx, time.Now().UTC()); err != nil {
			slog.Warn("cannot send, will retry", "error", err)
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(every):
		}
	}
}

// session es una sesión de Claude Code: numera sus eventos desde 0.
type session struct {
	port       int
	id, folder string
	next       int
	noticed    bool
}

func newSession(port int, folder string) *session {
	return &session{port: port, id: "dev-" + strconv.FormatInt(time.Now().UnixNano(), 36), folder: folder}
}

// call envía lo que envía Claude Code por un mensaje: la llamada y sus otros eventos.
func (s *session) call(ctx context.Context, now time.Time) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if !s.noticed {
		if err := hook.Send(ctx, s.port, signals.Notice{Hook: "SessionStart", Session: s.id, Folder: s.folder, At: now}); err != nil {
			return err
		}
		s.noticed = true
	}
	first := s.next
	n := int64(first)
	records := []map[string]any{
		s.event("user_prompt", now, nil),
		s.event("api_request", now, map[string]any{
			"request_id": fmt.Sprintf("%s-%d", s.id, first), "model": "claude-sonnet-5-5", "query_source": "repl_main_thread", "speed": "normal", "effort": "medium",
			"input_tokens": 400 + n, "output_tokens": 900 + n, "cache_read_tokens": 30_000 + 10*n, "cache_creation_5m_tokens": 1_200, "cache_creation_1h_tokens": 0,
			"cost_usd": 0.02, "duration_ms": 6_400, "context_window_size": 1_000_000,
		}),
		s.event("assistant_response", now, nil),
	}
	if err := s.send(ctx, records); err != nil {
		s.next = first
		return err
	}
	return nil
}

func (s *session) event(name string, at time.Time, attrs map[string]any) map[string]any {
	all := map[string]any{"event.name": name, "session.id": s.id, "event.sequence": s.next, "event.timestamp": at.Format("2006-01-02T15:04:05.000Z")}
	s.next++
	for k, v := range attrs {
		all[k] = v
	}
	return map[string]any{"timeUnixNano": strconv.FormatInt(at.UnixNano(), 10), "attributes": otlp(all)}
}

func (s *session) send(ctx context.Context, records []map[string]any) error {
	body, err := json.Marshal(map[string]any{"resourceLogs": []any{map[string]any{
		"resource":  map[string]any{"attributes": otlp(map[string]any{"service.name": "claude-code", "service.version": "2.1.345"})},
		"scopeLogs": []any{map[string]any{"logRecords": records}},
	}}})
	if err != nil {
		return fmt.Errorf("encode signals: %w", err)
	}
	url := "http://" + net.JoinHostPort("127.0.0.1", strconv.Itoa(s.port)) + "/v1/logs"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("build request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return fmt.Errorf("send signals: %w", err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("send signals: %s", res.Status)
	}
	return nil
}

// otlp pasa atributos sueltos a la forma de OTLP.
func otlp(attrs map[string]any) []any {
	var out []any
	for k, v := range attrs {
		kind := "intValue"
		switch v.(type) {
		case string:
			kind = "stringValue"
		case float64:
			kind = "doubleValue"
		}
		out = append(out, map[string]any{"key": k, "value": map[string]any{kind: v}})
	}
	return out
}
