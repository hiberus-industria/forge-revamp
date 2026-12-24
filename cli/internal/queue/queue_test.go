package queue

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/device"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

func openDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := statedb.Open(context.Background(), filepath.Join(t.TempDir(), "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := device.Save(context.Background(), db, device.Registration{ID: "dev-1"}); err != nil {
		t.Fatal(err)
	}
	return db
}

func ev(t *testing.T, n, rev int) event.UsageEvent {
	t.Helper()
	id, err := event.ID("fake", "s", fmt.Sprint(n))
	if err != nil {
		t.Fatal(err)
	}
	return event.UsageEvent{
		Schema: event.SchemaVersion, EventID: id, OccurredAt: time.Unix(1_800_000_000, 0).UTC(),
		DeviceID: "0193f2a1-7c4e-7b2a-9d3f-5e6a7b8c9d0e", Tool: event.Tool{Kind: "fake"}, ParserRev: rev,
		Session: event.Session{ExternalID: "s"}, Provider: event.Provider{Raw: "p"}, Model: event.Model{Raw: "m"},
		Speed: "standard",
	}
}

func evs(t *testing.T, from, to int) []event.UsageEvent {
	var out []event.UsageEvent
	for i := from; i < to; i++ {
		out = append(out, ev(t, i, 1))
	}
	return out
}

// fakeIngester simula el servidor: guarda lo recibido o falla con err.
type fakeIngester struct {
	err      error
	reject   map[int]string // posición en el lote → motivo
	received []string       // eventIds aceptados
	batches  []int          // tamaño de cada lote
	devices  []string       // deviceId de cada aceptado
	revoked  string         // deviceId que rechaza con 403
	onReject func()         // se llama antes de ese 403
}

func (f *fakeIngester) Ingest(_ context.Context, events []json.RawMessage) (api.IngestResult, error) {
	if f.err != nil {
		return api.IngestResult{}, f.err
	}
	f.batches = append(f.batches, len(events))
	res := api.IngestResult{Rejected: []api.RejectedEvent{}}
	for i, raw := range events {
		if reason, ok := f.reject[i]; ok {
			res.Rejected = append(res.Rejected, api.RejectedEvent{Index: i, Reason: reason})
			continue
		}
		var e struct {
			EventID  string `json:"eventId"`
			DeviceID string `json:"deviceId"`
		}
		_ = json.Unmarshal(raw, &e)
		if f.revoked != "" && e.DeviceID == f.revoked {
			if f.onReject != nil {
				f.onReject()
			}
			return api.IngestResult{}, problem(http.StatusForbidden, "urn:forge:device-not-allowed")
		}
		f.received = append(f.received, e.EventID)
		f.devices = append(f.devices, e.DeviceID)
		res.Accepted++
	}
	return res, nil
}

func stats(t *testing.T, q *Queue) Stats {
	t.Helper()
	s, err := q.Stats(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestEnqueueDedupesByEventIDAndKeepsHigherParserRev(t *testing.T) {
	ctx := context.Background()
	q := New(openDB(t))
	if n, err := q.Enqueue(ctx, []event.UsageEvent{ev(t, 1, 1), ev(t, 2, 1)}); err != nil || n != 2 {
		t.Fatalf("first enqueue: n=%d err=%v", n, err)
	}
	// Mismo eventId y mismo parserRev: no-op. parserRev mayor: sustituye.
	n, err := q.Enqueue(ctx, []event.UsageEvent{ev(t, 1, 1), ev(t, 2, 2)})
	if err != nil || n != 1 {
		t.Fatalf("second enqueue: n=%d err=%v", n, err)
	}
	// parserRev menor: no baja.
	if n, _ := q.Enqueue(ctx, []event.UsageEvent{ev(t, 2, 1)}); n != 0 {
		t.Fatalf("lower parserRev replaced the queued event")
	}
	items, err := q.Peek(ctx, 10)
	if err != nil || len(items) != 2 {
		t.Fatalf("peek: %d items, err=%v", len(items), err)
	}
	var e event.UsageEvent
	if err := json.Unmarshal(items[1].Payload, &e); err != nil || e.ParserRev != 2 {
		t.Fatalf("payload not replaced: rev=%d err=%v", e.ParserRev, err)
	}
}

func TestOfflineAccumulatesAndSendsWhenBack(t *testing.T) {
	ctx := context.Background()
	db := openDB(t)
	q := New(db)
	ing := &fakeIngester{err: fmt.Errorf("post: %w", errors.New("dial tcp: connection refused"))}
	s := NewSender(db, q, ing)
	now := time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }

	// Sin red: dos pasadas encolan y el envío falla sin perder nada.
	for pass := range 2 {
		if _, err := q.Enqueue(ctx, evs(t, pass*300, pass*300+300)); err != nil {
			t.Fatal(err)
		}
		if _, err := s.Flush(ctx); err == nil {
			t.Fatal("flush without network succeeded")
		}
		now = now.Add(time.Hour) // pasado el backoff
	}
	if got := stats(t, q).Pending; got != 600 {
		t.Fatalf("pending = %d, want 600", got)
	}
	// Dentro del backoff no se intenta.
	ing.err = nil
	s.backoff = Backoff{failures: 1, retryAt: now.Add(time.Minute)}
	if _, err := s.Flush(ctx); !errors.Is(err, ErrBackoff) {
		t.Fatalf("flush during backoff: %v", err)
	}
	// Vuelve la red: se envía todo en lotes de ≤ 500.
	now = now.Add(time.Hour)
	res, err := s.Flush(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if res.Accepted != 600 || len(ing.batches) != 2 || ing.batches[0] != MaxBatch || ing.batches[1] != 100 {
		t.Fatalf("res=%+v batches=%v", res, ing.batches)
	}
	if got := stats(t, q).Pending; got != 0 {
		t.Fatalf("pending after flush = %d", got)
	}
}

func TestBackoffGrowsUpTo15Minutes(t *testing.T) {
	db := openDB(t)
	q := New(db)
	if _, err := q.Enqueue(context.Background(), evs(t, 0, 1)); err != nil {
		t.Fatal(err)
	}
	s := NewSender(db, q, &fakeIngester{err: &api.HTTPError{Status: 503}})
	now := time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	var waits []time.Duration
	for range 8 {
		_, _ = s.Flush(context.Background())
		waits = append(waits, s.backoff.retryAt.Sub(now))
		now = s.backoff.retryAt
	}
	want := []time.Duration{30 * time.Second, time.Minute, 2 * time.Minute, 4 * time.Minute, 8 * time.Minute, 15 * time.Minute, 15 * time.Minute, 15 * time.Minute}
	for i := range want {
		if waits[i] != want[i] {
			t.Fatalf("waits = %v, want %v", waits, want)
		}
	}
}

func TestRejectedGoesToDeadLetterAndDoesNotBlock(t *testing.T) {
	ctx := context.Background()
	db := openDB(t)
	q := New(db)
	if _, err := q.Enqueue(ctx, evs(t, 0, 3)); err != nil {
		t.Fatal(err)
	}
	ing := &fakeIngester{reject: map[int]string{1: "conflict"}}
	s := NewSender(db, q, ing)
	res, err := s.Flush(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if res.Accepted != 2 || res.Rejected != 1 {
		t.Fatalf("res = %+v", res)
	}
	st := stats(t, q)
	if st.Pending != 0 || st.DeadLetter != 1 {
		t.Fatalf("stats = %+v", st)
	}
	var reason string
	if err := db.QueryRow("SELECT reason FROM dead_letter").Scan(&reason); err != nil || reason != "conflict" {
		t.Fatalf("dead letter reason = %q err=%v", reason, err)
	}
	// La cola sigue: lo siguiente se envía.
	ing.reject = nil
	if _, err := q.Enqueue(ctx, evs(t, 3, 4)); err != nil {
		t.Fatal(err)
	}
	if res, err := s.Flush(ctx); err != nil || res.Accepted != 1 {
		t.Fatalf("next flush res=%+v err=%v", res, err)
	}
}

// problem es la respuesta de error de Forge con ese type.
func problem(status int, typ string) error {
	return fmt.Errorf("post: %w", &api.HTTPError{Status: status, Problem: api.Problem{Type: typ}})
}

// Lo que no es de las tres causas de D216 deja la cola entera y se repite.
func TestTransientFailuresKeepTheQueueAndBackOff(t *testing.T) {
	for name, cause := range map[string]error{
		"sin red":                    errors.New("dial tcp: connection refused"),
		"401 tras renovar":           problem(http.StatusUnauthorized, ""),
		"403 del proxy":              problem(http.StatusForbidden, ""),
		"403 con otro type":          problem(http.StatusForbidden, "about:blank"),
		"404":                        problem(http.StatusNotFound, ""),
		"408":                        problem(http.StatusRequestTimeout, ""),
		"500":                        problem(http.StatusInternalServerError, ""),
		"503 sin poder ver el token": problem(http.StatusServiceUnavailable, "urn:forge:identity-unavailable"),
	} {
		t.Run(name, func(t *testing.T) {
			ctx := context.Background()
			db := openDB(t)
			q := New(db)
			if _, err := q.Enqueue(ctx, evs(t, 0, 3)); err != nil {
				t.Fatal(err)
			}
			ing := &fakeIngester{err: cause}
			s := NewSender(db, q, ing)
			now := time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC)
			s.now = func() time.Time { return now }
			if _, err := s.Flush(ctx); !errors.Is(err, cause) {
				t.Fatalf("flush: %v", err)
			}
			if b, err := ReadBlocked(ctx, db); err != nil || b != nil {
				t.Fatalf("blocked = %+v err=%v", b, err)
			}
			if st := stats(t, q); st.Pending != 3 || st.DeadLetter != 0 {
				t.Fatalf("stats = %+v", st)
			}
			if _, err := s.Flush(ctx); !errors.Is(err, ErrBackoff) {
				t.Fatalf("flush during backoff: %v", err)
			}
			// Se arregla solo: al tocar el reintento sale todo.
			ing.err = nil
			now = now.Add(backoffBase)
			if res, err := s.Flush(ctx); err != nil || res.Accepted != 3 {
				t.Fatalf("retry res=%+v err=%v", res, err)
			}
		})
	}
}

// Las tres causas de D216 paran el envío, cada una con su motivo.
func TestOnlyThreeCausesBlockSendingAndKeepQueue(t *testing.T) {
	for want, cause := range map[string]error{
		BlockedSessionExpired: fmt.Errorf("get access token: %w", api.ErrSessionExpired),
		BlockedDeviceRevoked:  problem(http.StatusForbidden, "urn:forge:device-not-allowed"),
		BlockedNoAccess:       problem(http.StatusForbidden, "urn:forge:no-access"),
	} {
		t.Run(want, func(t *testing.T) {
			ctx := context.Background()
			db := openDB(t)
			q := New(db)
			if _, err := q.Enqueue(ctx, evs(t, 0, 2)); err != nil {
				t.Fatal(err)
			}
			ing := &fakeIngester{err: cause}
			s := NewSender(db, q, ing)
			if _, err := s.Flush(ctx); !errors.Is(err, cause) {
				t.Fatalf("flush: %v", err)
			}
			b, err := ReadBlocked(ctx, db)
			if err != nil || b == nil || b.Reason != want {
				t.Fatalf("blocked = %+v err=%v", b, err)
			}
			ing.err = nil
			if _, err := s.Flush(ctx); !errors.Is(err, ErrBlocked) {
				t.Fatalf("flush while blocked: %v", err)
			}
			if st := stats(t, q); st.Pending != 2 || st.DeadLetter != 0 {
				t.Fatalf("queue changed: %+v", st)
			}
			if err := Unblock(ctx, db); err != nil {
				t.Fatal(err)
			}
			if res, err := s.Flush(ctx); err != nil || res.Accepted != 2 {
				t.Fatalf("after unblock res=%+v err=%v", res, err)
			}
		})
	}
}

// Los usos encolados con un dispositivo quitado salen con el nuevo y sin otro
// cambio (D123).
func TestQueuedEventsAreSentWithTheCurrentDevice(t *testing.T) {
	ctx := context.Background()
	db := openDB(t)
	q := New(db)
	if _, err := q.Enqueue(ctx, evs(t, 0, 3)); err != nil {
		t.Fatal(err)
	}
	ing := &fakeIngester{revoked: "dev-1"}
	s := NewSender(db, q, ing)
	if _, err := s.Flush(ctx); !errors.Is(err, api.ErrDeviceNotAllowed) {
		t.Fatalf("flush: %v", err)
	}
	if b, _ := ReadBlocked(ctx, db); b == nil || b.Reason != BlockedDeviceRevoked {
		t.Fatalf("blocked = %+v", b)
	}
	if err := device.Save(ctx, db, device.Registration{ID: "dev-2"}); err != nil {
		t.Fatal(err)
	}
	if err := Unblock(ctx, db); err != nil {
		t.Fatal(err)
	}
	if _, err := q.Enqueue(ctx, evs(t, 3, 5)); err != nil {
		t.Fatal(err)
	}
	if res, err := s.Flush(ctx); err != nil || res.Accepted != 5 {
		t.Fatalf("res=%+v err=%v", res, err)
	}
	for _, id := range ing.devices {
		if id != "dev-2" {
			t.Fatalf("devices = %v", ing.devices)
		}
	}
}

// Al poner el deviceId, el resto del evento queda igual.
func TestStampOnlyChangesTheDevice(t *testing.T) {
	want := ev(t, 1, 3)
	want.Tokens.Input = 123456789
	raw, err := json.Marshal(&want)
	if err != nil {
		t.Fatal(err)
	}
	out, err := stamp([]Item{{EventID: want.EventID, Payload: raw}}, "dev-2")
	if err != nil {
		t.Fatal(err)
	}
	want.DeviceID = "dev-2"
	wantRaw, err := json.Marshal(&want)
	if err != nil {
		t.Fatal(err)
	}
	var got, expected any
	if json.Unmarshal(out[0], &got) != nil || json.Unmarshal(wantRaw, &expected) != nil || !reflect.DeepEqual(got, expected) {
		t.Fatalf("got  %s\nwant %s", out[0], wantRaw)
	}
}

// forge login registra otro dispositivo mientras un lote viaja con el anterior:
// el 403 no para el envío y el lote sale enseguida con el nuevo.
func TestRejectionOfAReplacedDeviceDoesNotBlock(t *testing.T) {
	ctx := context.Background()
	db := openDB(t)
	q := New(db)
	if _, err := q.Enqueue(ctx, evs(t, 0, 2)); err != nil {
		t.Fatal(err)
	}
	ing := &fakeIngester{revoked: "dev-1", onReject: func() {
		if err := device.Save(ctx, db, device.Registration{ID: "dev-2"}); err != nil {
			t.Error(err)
		}
	}}
	if res, err := NewSender(db, q, ing).Flush(ctx); err != nil || res.Accepted != 2 {
		t.Fatalf("res=%+v err=%v", res, err)
	}
	if b, err := ReadBlocked(ctx, db); err != nil || b != nil {
		t.Fatalf("blocked = %+v err=%v", b, err)
	}
}

// Un uso apartado que el servidor acepta después sale de dead_letter; uno que
// vuelve a rechazar se queda.
func TestAcceptedEventLeavesDeadLetter(t *testing.T) {
	ctx := context.Background()
	db := openDB(t)
	q := New(db)
	if _, err := q.Enqueue(ctx, evs(t, 0, 2)); err != nil {
		t.Fatal(err)
	}
	ing := &fakeIngester{reject: map[int]string{0: "invalid", 1: "invalid"}}
	s := NewSender(db, q, ing)
	if _, err := s.Flush(ctx); err != nil {
		t.Fatal(err)
	}
	if st := stats(t, q); st.DeadLetter != 2 {
		t.Fatalf("stats = %+v", st)
	}
	// Una relectura los corrige: el primero vale y el segundo sigue mal.
	if _, err := q.Enqueue(ctx, []event.UsageEvent{ev(t, 0, 2), ev(t, 1, 2)}); err != nil {
		t.Fatal(err)
	}
	ing.reject = map[int]string{1: "conflict"}
	if _, err := s.Flush(ctx); err != nil {
		t.Fatal(err)
	}
	var id, reason string
	if err := db.QueryRow("SELECT event_id, reason FROM dead_letter").Scan(&id, &reason); err != nil {
		t.Fatal(err)
	}
	if st := stats(t, q); st.Pending != 0 || st.DeadLetter != 1 || id != ev(t, 1, 1).EventID || reason != "conflict" {
		t.Fatalf("stats=%+v id=%s reason=%s", st, id, reason)
	}
}

// El heartbeat cuenta lo rechazado en los últimos 30 días, por herramienta y
// motivo (D218); los before_launch no son un fallo (D214).
func TestRejectedCountsLast30DaysByToolAndReason(t *testing.T) {
	ctx := context.Background()
	db := openDB(t)
	q := New(db)
	now := time.Date(2026, 12, 24, 9, 0, 0, 0, time.UTC)
	q.now = func() time.Time { return now }
	if got, err := q.Rejected(ctx); err != nil || len(got) != 0 {
		t.Fatalf("empty: %+v err=%v", got, err)
	}
	other := ev(t, 3, 1)
	other.Tool.Kind = "other"
	if _, err := q.Enqueue(ctx, append(evs(t, 0, 3), other, ev(t, 4, 1), ev(t, 5, 1))); err != nil {
		t.Fatal(err)
	}
	ing := &fakeIngester{reject: map[int]string{0: "clock", 1: "clock", 2: "invalid", 3: "clock", 4: "before_launch"}}
	if _, err := NewSender(db, q, ing).Flush(ctx); err != nil {
		t.Fatal(err)
	}
	want := []api.RejectedUsage{
		{ToolKind: "fake", Reason: "clock", Count: 2},
		{ToolKind: "fake", Reason: "invalid", Count: 1},
		{ToolKind: "other", Reason: "clock", Count: 1},
	}
	now = now.Add(30 * 24 * time.Hour)
	if got, err := q.Rejected(ctx); err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("rejected = %+v err=%v, want %+v", got, err, want)
	}
	now = now.Add(time.Second)
	if got, err := q.Rejected(ctx); err != nil || len(got) != 0 {
		t.Fatalf("after 30 days: %+v err=%v", got, err)
	}
}

func TestRateLimitedWaitsRetryAfter(t *testing.T) {
	ctx := context.Background()
	db := openDB(t)
	q := New(db)
	if _, err := q.Enqueue(ctx, evs(t, 0, 1)); err != nil {
		t.Fatal(err)
	}
	s := NewSender(db, q, &fakeIngester{err: &api.HTTPError{Status: http.StatusTooManyRequests, RetryAfter: 42 * time.Second}})
	now := time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	if _, err := s.Flush(ctx); !errors.Is(err, api.ErrRateLimited) {
		t.Fatalf("flush: %v", err)
	}
	if s.backoff.retryAt.Sub(now) != 42*time.Second {
		t.Fatalf("retry in %v", s.backoff.retryAt.Sub(now))
	}
	if b, _ := ReadBlocked(ctx, db); b != nil {
		t.Fatal("429 must not block sending")
	}
}

func TestWholeBatchClientErrorIsDeadLettered(t *testing.T) {
	for _, status := range []int{http.StatusBadRequest, http.StatusRequestEntityTooLarge, http.StatusUnsupportedMediaType} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			ctx := context.Background()
			db := openDB(t)
			q := New(db)
			if _, err := q.Enqueue(ctx, evs(t, 0, 3)); err != nil {
				t.Fatal(err)
			}
			s := NewSender(db, q, &fakeIngester{err: &api.HTTPError{Status: status}})
			if _, err := s.Flush(ctx); err == nil {
				t.Fatal("expected error")
			}
			if st := stats(t, q); st.Pending != 0 || st.DeadLetter != 3 {
				t.Fatalf("stats = %+v", st)
			}
			var reason string
			if err := db.QueryRow("SELECT DISTINCT reason FROM dead_letter").Scan(&reason); err != nil || reason != fmt.Sprintf("http_%d", status) {
				t.Fatalf("reason = %q err=%v", reason, err)
			}
		})
	}
}

func TestSentTotalsCountWhatTheServerHasByTool(t *testing.T) {
	ctx := context.Background()
	db := openDB(t)
	q := New(db)
	events := evs(t, 0, 3)
	cost, credits := 0.25, 3.0
	events[0].Reported = event.Reported{CostUSD: &cost}
	events[1].Reported = event.Reported{CostUSD: &cost, Credits: &credits}
	other := ev(t, 9, 1)
	other.Tool.Kind = "other"
	if _, err := q.Enqueue(ctx, append(events, other)); err != nil {
		t.Fatal(err)
	}
	// El segundo se rechaza: no cuenta como enviado.
	if _, err := NewSender(db, q, &fakeIngester{reject: map[int]string{2: "conflict"}}).Flush(ctx); err != nil {
		t.Fatal(err)
	}
	got, err := SentTotals(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	want := []SentTotal{{ToolKind: "fake", Events: 2, CostUSD: 0.5, Credits: 3}, {ToolKind: "other", Events: 1}}
	if len(got) != len(want) || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("totals = %+v, want %+v", got, want)
	}
	// Se acumula entre envíos.
	if _, err := q.Enqueue(ctx, evs(t, 10, 12)); err != nil {
		t.Fatal(err)
	}
	if _, err := NewSender(db, q, &fakeIngester{}).Flush(ctx); err != nil {
		t.Fatal(err)
	}
	if got, _ := SentTotals(ctx, db); got[0].Events != 4 {
		t.Fatalf("fake events after second flush = %d, want 4", got[0].Events)
	}
}
