// Package guardtest envía señales numeradas al puerto de telemetría y comprueba que
// todas llegan al diario.
package guardtest

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/home"
)

// Signals son las que se envían a un centro.
type Signals struct {
	Home home.Home
	Port int
	sent atomic.Int64
}

// Send envía una señal, como una herramienta que no la repite.
func (s *Signals) Send(t *testing.T) {
	t.Helper()
	n := s.sent.Add(1)
	body := fmt.Sprintf(`{"resourceLogs":[{"scopeLogs":[{"logRecords":[{"attributes":[{"key":"event.name","value":{"stringValue":"api_request"}},{"key":"session.id","value":{"stringValue":%s}}]}]}]}]}`, mark(n))
	client := &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{DisableKeepAlives: true}}
	res, err := client.Post(fmt.Sprintf("http://127.0.0.1:%d/v1/logs", s.Port), "application/json", strings.NewReader(body))
	if err != nil {
		t.Errorf("signal %d lost: %v", n, err)
		return
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Errorf("signal %d lost: %s", n, res.Status)
	}
}

func mark(n int64) string { return fmt.Sprintf(`"signal-%d"`, n) }

// Keep envía una cada 20 ms hasta que se llama a stop.
func (s *Signals) Keep(t *testing.T) (stop func()) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		for ctx.Err() == nil {
			s.Send(t)
			time.Sleep(20 * time.Millisecond)
		}
	}()
	return func() { cancel(); <-done }
}

// Stored espera a que estén todas en el diario.
func (s *Signals) Stored(t *testing.T) {
	t.Helper()
	end := time.Now().Add(30 * time.Second)
	for {
		missing := s.missing()
		if len(missing) == 0 {
			return
		}
		if time.Now().After(end) {
			t.Fatalf("%d of %d signals are not in the journal: %v", len(missing), s.sent.Load(), missing)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func (s *Signals) missing() []string {
	files, _ := filepath.Glob(filepath.Join(s.Home.Telemetry(), "*.receiver.jsonl"))
	var journal strings.Builder
	for _, f := range files {
		b, _ := os.ReadFile(f)
		journal.Write(b)
	}
	var out []string
	for n := range s.sent.Load() {
		if m := mark(n + 1); !strings.Contains(journal.String(), m) {
			out = append(out, m)
		}
	}
	return out
}
