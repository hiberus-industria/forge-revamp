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
		{http.StatusForbidden, ErrForbidden},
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
