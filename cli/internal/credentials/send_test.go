package credentials_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/auth"
	"github.com/hiberus-industria/forge/cli/internal/auth/authtest"
	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/fake"
	"github.com/hiberus-industria/forge/cli/internal/credentials"
	"github.com/hiberus-industria/forge/cli/internal/device"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

// Con el refresh token rechazado (invalid_grant), el envío se para como
// «sesión caducada» sin llamar a la API y sin perder la cola (08 § Daemon).
func TestInvalidGrantBlocksSendingAndKeepsQueue(t *testing.T) {
	ctx := context.Background()
	k := authtest.New("forge-cli")
	defer k.Close()
	k.InvalidGrant.Store(true)

	var ingests atomic.Int32
	forge := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		ingests.Add(1)
		w.WriteHeader(500)
	}))
	defer forge.Close()

	dir := t.TempDir()
	s := store(dir)
	if err := s.Save(stale(k)); err != nil {
		t.Fatal(err)
	}
	db, err := statedb.Open(ctx, filepath.Join(dir, "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if err := device.Save(ctx, db, device.Registration{ID: "dev-1"}); err != nil {
		t.Fatal(err)
	}
	q := queue.New(db)
	batch, _, err := fake.NewGenerator("anthropic", 3).Collect(ctx, collect.Env{}, collect.Cursor{}, time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := q.Enqueue(ctx, batch.Events); err != nil {
		t.Fatal(err)
	}

	client := api.New(forge.URL, &credentials.DaemonSource{Store: s, Refresh: refresher})
	sender := queue.NewSender(db, q, client)
	if _, err := sender.Flush(ctx); !errors.Is(err, api.ErrSessionExpired) {
		t.Fatalf("flush: %v", err)
	}
	b, err := queue.ReadBlocked(ctx, db)
	if err != nil || b == nil || b.Reason != queue.BlockedSessionExpired {
		t.Fatalf("bloqueo = %+v, %v", b, err)
	}
	st, err := q.Stats(ctx)
	if err != nil || st.Pending != 3 || st.DeadLetter != 0 {
		t.Fatalf("la cola cambió: %+v %v", st, err)
	}
	if ingests.Load() != 0 {
		t.Fatal("no debe llamar a la API sin token")
	}
}

// El servidor rechaza un token vigente (401): el daemon lo renueva y el envío
// sale sin que la persona haga nada. Con Keycloak caído, espera sin pararse.
func TestRejectedTokenIsRenewedAndSent(t *testing.T) {
	ctx := context.Background()
	k := authtest.New("forge-cli")
	defer k.Close()
	forge := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer access-1" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"accepted":2,"duplicated":0,"superseded":0,"rejected":[]}`))
	}))
	defer forge.Close()

	dir := t.TempDir()
	s := store(dir)
	c := stale(k)
	c.Expiry = time.Now().Add(time.Hour)
	if err := s.Save(c); err != nil {
		t.Fatal(err)
	}
	db, err := statedb.Open(ctx, filepath.Join(dir, "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if err := device.Save(ctx, db, device.Registration{ID: "dev-1"}); err != nil {
		t.Fatal(err)
	}
	q := queue.New(db)
	batch, _, err := fake.NewGenerator("anthropic", 2).Collect(ctx, collect.Env{}, collect.Cursor{}, time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := q.Enqueue(ctx, batch.Events); err != nil {
		t.Fatal(err)
	}

	down := func(context.Context, credentials.Credentials) (auth.Token, error) {
		return auth.Token{}, errors.New("dial tcp: connection refused")
	}
	client := api.New(forge.URL, &credentials.DaemonSource{Store: s, Refresh: down})
	if _, err := queue.NewSender(db, q, client).Flush(ctx); err == nil {
		t.Fatal("sin Keycloak no puede enviar")
	}
	if st, _ := q.Stats(ctx); st.Pending != 2 || st.DeadLetter != 0 {
		t.Fatalf("la cola cambió: %+v", st)
	}

	client = api.New(forge.URL, &credentials.DaemonSource{Store: s, Refresh: refresher})
	if res, err := queue.NewSender(db, q, client).Flush(ctx); err != nil || res.Accepted != 2 {
		t.Fatalf("flush: %+v %v", res, err)
	}
	if b, err := queue.ReadBlocked(ctx, db); err != nil || b != nil {
		t.Fatalf("bloqueo = %+v, %v", b, err)
	}
}
