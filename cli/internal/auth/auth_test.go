package auth_test

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/auth"
	"github.com/hiberus-industria/forge/cli/internal/auth/authtest"
)

func client(t *testing.T, k *authtest.Keycloak) *auth.Client {
	t.Helper()
	c, err := auth.Discover(context.Background(), http.DefaultClient, k.Issuer(), "forge-cli")
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestDeviceFlow(t *testing.T) {
	k := authtest.New("forge-cli")
	defer k.Close()
	k.PendingPolls = 1
	c := client(t, k)

	code, err := c.StartDevice(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if code.UserCode != authtest.UserCode || code.BrowserURL() != k.Issuer()+"/device?user_code="+authtest.UserCode {
		t.Fatalf("código inesperado: %+v", code)
	}
	tok, err := c.WaitDevice(context.Background(), code)
	if err != nil {
		t.Fatal(err)
	}
	if tok.AccessToken == "" || tok.RefreshToken == "" || time.Until(tok.Expiry) < 4*time.Minute {
		t.Fatalf("token incompleto: %+v", tok)
	}
}

func TestDeviceFlowDenied(t *testing.T) {
	k := authtest.New("forge-cli")
	defer k.Close()
	k.DenyDevice = true
	c := client(t, k)
	code, err := c.StartDevice(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.WaitDevice(context.Background(), code); !errors.Is(err, auth.ErrDenied) {
		t.Fatalf("esperaba ErrDenied: %v", err)
	}
}

func TestRefresh(t *testing.T) {
	k := authtest.New("forge-cli")
	defer k.Close()
	c := client(t, k)

	tok, err := c.Refresh(context.Background(), "refresh-0")
	if err != nil || tok.AccessToken != "access-1" || tok.RefreshToken != "refresh-1" {
		t.Fatalf("refresh: %+v %v", tok, err)
	}
	k.InvalidGrant.Store(true)
	if _, err := c.Refresh(context.Background(), "refresh-1"); !errors.Is(err, auth.ErrInvalidGrant) {
		t.Fatalf("esperaba ErrInvalidGrant: %v", err)
	}
}

func TestRevoke(t *testing.T) {
	k := authtest.New("forge-cli")
	defer k.Close()
	if err := client(t, k).Revoke(context.Background(), "refresh-1"); err != nil {
		t.Fatal(err)
	}
	if k.Revoked.Load() != 1 {
		t.Fatal("no se revocó")
	}
}

func TestDiscoverWithoutDeviceEndpoint(t *testing.T) {
	srv := http.NewServeMux()
	srv.HandleFunc("/realms/x/.well-known/openid-configuration", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"issuer":"x","token_endpoint":"t"}`))
	})
	s := newServer(t, srv)
	if _, err := auth.Discover(context.Background(), http.DefaultClient, s+"/realms/x", "forge-cli"); err == nil {
		t.Fatal("sin device endpoint debe fallar")
	}
}
