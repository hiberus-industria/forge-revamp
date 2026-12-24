package api

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestIngestSendsGzipWithBearer(t *testing.T) {
	var got struct {
		Events []json.RawMessage `json:"events"`
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/ingest/events" || r.Method != http.MethodPost {
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
		}
		if r.Header.Get("Authorization") != "Bearer tok" || r.Header.Get("Content-Encoding") != "gzip" {
			t.Errorf("headers = %v", r.Header)
		}
		zr, err := gzip.NewReader(r.Body)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.NewDecoder(zr).Decode(&got); err != nil {
			t.Fatal(err)
		}
		_, _ = w.Write([]byte(`{"accepted":1,"duplicated":0,"superseded":0,"rejected":[{"index":1,"eventId":null,"reason":"invalid","detail":"x"}]}`))
	}))
	defer srv.Close()

	res, err := New(srv.URL+"/", StaticToken("tok")).Ingest(context.Background(),
		[]json.RawMessage{json.RawMessage(`{"a":1}`), json.RawMessage(`{"b":2}`)})
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Events) != 2 || res.Accepted != 1 || len(res.Rejected) != 1 || res.Rejected[0].Reason != "invalid" {
		t.Fatalf("got=%d res=%+v", len(got.Events), res)
	}
}

func TestErrorsMapToSentinels(t *testing.T) {
	cases := []struct {
		status int
		want   error
	}{
		{http.StatusUnauthorized, ErrUnauthorized},
		{http.StatusTooManyRequests, ErrRateLimited},
	}
	for _, c := range cases {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/problem+json")
			w.Header().Set("Retry-After", "7")
			w.WriteHeader(c.status)
			_, _ = w.Write([]byte(`{"title":"nope"}`))
		}))
		_, err := New(srv.URL, StaticToken("t")).Channels(context.Background())
		srv.Close()
		if !errors.Is(err, c.want) {
			t.Errorf("status %d: err = %v", c.status, err)
		}
		var he *HTTPError
		if !errors.As(err, &he) || he.Problem.Title != "nope" {
			t.Errorf("status %d: problem not decoded: %v", c.status, err)
		}
		if c.status == http.StatusTooManyRequests && he.RetryAfter != 7*time.Second {
			t.Errorf("RetryAfter = %v", he.RetryAfter)
		}
	}
}

// Un proxy también responde 403 y 503: solo cuenta el type (D216).
func TestTypedProblemsMapToSentinels(t *testing.T) {
	typed := []error{ErrNoAccess, ErrDeviceNotAllowed, ErrTrackerNotConfigured}
	for _, c := range []struct {
		status int
		typ    string
		want   error
	}{
		{http.StatusForbidden, "urn:forge:no-access", ErrNoAccess},
		{http.StatusForbidden, "urn:forge:device-not-allowed", ErrDeviceNotAllowed},
		{http.StatusServiceUnavailable, "urn:forge:tracker-not-configured", ErrTrackerNotConfigured},
		{http.StatusServiceUnavailable, "urn:forge:identity-unavailable", nil},
		{http.StatusForbidden, "about:blank", nil},
		{http.StatusForbidden, "", nil},
		{http.StatusBadGateway, "urn:forge:no-access", nil},
	} {
		err := error(&HTTPError{Status: c.status, Problem: Problem{Type: c.typ}})
		for _, s := range typed {
			if got, want := errors.Is(err, s), errors.Is(c.want, s); got != want {
				t.Errorf("%d %q: errors.Is(%v) = %v", c.status, c.typ, s, got)
			}
		}
	}
}

// renewing es una fuente que sabe renovar, como la del daemon.
type renewing struct {
	next     string
	err      error
	rejected []string
}

func (r *renewing) Token(context.Context) (string, error) { return "old", nil }

func (r *renewing) Renew(_ context.Context, rejected string) (string, error) {
	r.rejected = append(r.rejected, rejected)
	return r.next, r.err
}

func TestUnauthorizedRenewsOnceAndRepeatsTheRequest(t *testing.T) {
	var tokens []string
	valid := "Bearer new"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tokens = append(tokens, r.Header.Get("Authorization"))
		// El cuerpo llega entero las dos veces.
		zr, err := gzip.NewReader(r.Body)
		if err != nil {
			t.Errorf("body: %v", err)
			return
		}
		var body struct {
			Events []json.RawMessage `json:"events"`
		}
		if err := json.NewDecoder(zr).Decode(&body); err != nil || len(body.Events) != 1 {
			t.Errorf("body = %+v, %v", body, err)
		}
		if r.Header.Get("Authorization") != valid {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"accepted":1,"rejected":[]}`))
	}))
	defer srv.Close()
	send := func(src TokenSource) error {
		tokens = nil
		_, err := New(srv.URL, src).Ingest(context.Background(), []json.RawMessage{json.RawMessage(`{"a":1}`)})
		return err
	}

	src := &renewing{next: "new"}
	if err := send(src); err != nil || len(tokens) != 2 || len(src.rejected) != 1 || src.rejected[0] != "old" {
		t.Fatalf("err=%v tokens=%v rejected=%v", err, tokens, src.rejected)
	}
	// Sigue el 401: no se insiste.
	valid = "Bearer other"
	src = &renewing{next: "new"}
	if err := send(src); !errors.Is(err, ErrUnauthorized) || len(tokens) != 2 || len(src.rejected) != 1 {
		t.Fatalf("still rejected: err=%v tokens=%v", err, tokens)
	}
	// La fuente no tiene otro mejor: no se repite.
	if err := send(&renewing{next: "old"}); !errors.Is(err, ErrUnauthorized) || len(tokens) != 1 {
		t.Fatalf("same token: err=%v tokens=%v", err, tokens)
	}
	// No se puede renovar: llega el motivo.
	if err := send(&renewing{err: ErrSessionExpired}); !errors.Is(err, ErrSessionExpired) || len(tokens) != 1 {
		t.Fatalf("cannot renew: err=%v tokens=%v", err, tokens)
	}
	// Los comandos no renuevan (solo el daemon).
	if err := send(StaticToken("old")); !errors.Is(err, ErrUnauthorized) || len(tokens) != 1 {
		t.Fatalf("static token: err=%v tokens=%v", err, tokens)
	}
}

func TestHeartbeatSendsEmptyArraysNotNull(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		if _, ok := body["collectors"].([]any); !ok {
			t.Errorf("collectors = %v", body["collectors"])
		}
		if _, ok := body["discardedChannels"].([]any); !ok {
			t.Errorf("discardedChannels = %v", body["discardedChannels"])
		}
		if _, ok := body["rejected"].([]any); !ok {
			t.Errorf("rejected = %v", body["rejected"])
		}
		if v, ok := body["doctor"]; !ok || v != nil {
			t.Errorf("doctor = %v (present=%v), want null", v, ok)
		}
		_, _ = w.Write([]byte(`{"minCliVersion":"0.1.0","resyncRequests":[]}`))
	}))
	defer srv.Close()
	reply, err := New(srv.URL, StaticToken("t")).SendHeartbeat(context.Background(), Heartbeat{DeviceID: "d", CLIVersion: "dev"})
	if err != nil || reply.MinCLIVersion != "0.1.0" {
		t.Fatalf("reply=%+v err=%v", reply, err)
	}
}

func TestSaveRedmineKeyReturnsProblem(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/me/credentials/redmine" || r.Method != http.MethodPut {
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
		}
		var body struct {
			APIKey string `json:"apiKey"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.APIKey != "k3y-de-ana" {
			t.Errorf("body = %+v, %v", body, err)
		}
		w.Header().Set("Content-Type", "application/problem+json")
		w.WriteHeader(http.StatusUnprocessableEntity)
		_, _ = w.Write([]byte(`{"title":"La clave es de otra persona","status":422,"detail":"Copia la clave desde tu cuenta."}`))
	}))
	defer srv.Close()

	_, err := New(srv.URL, StaticToken("tok")).SaveRedmineKey(context.Background(), "k3y-de-ana")
	var he *HTTPError
	if !errors.As(err, &he) || he.Status != 422 || he.Problem.Title != "La clave es de otra persona" {
		t.Fatalf("err = %v", err)
	}
}

func TestRedmineKeyDecodes(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"login":"ana.garcia","last4":"4567","invalid":true,"updatedAt":"2026-12-11T10:00:00Z","lastExportAt":null}`))
	}))
	defer srv.Close()

	k, err := New(srv.URL, StaticToken("tok")).RedmineKey(context.Background())
	if err != nil || k != (RedmineKey{Login: "ana.garcia", Last4: "4567", Invalid: true}) {
		t.Fatalf("key = %+v, err = %v", k, err)
	}
}
