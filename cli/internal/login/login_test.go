package login_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/auth"
	"github.com/hiberus-industria/forge/cli/internal/auth/authtest"
	"github.com/hiberus-industria/forge/cli/internal/credentials"
	"github.com/hiberus-industria/forge/cli/internal/daemon"
	"github.com/hiberus-industria/forge/cli/internal/login"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

// forgeAPI es un servidor de Forge mínimo para el login.
type forgeAPI struct {
	*httptest.Server
	meStatus int
	meType   string
	mu       sync.Mutex
	regs     []api.DeviceRegistration
}

func newForgeAPI(t *testing.T, issuer string) *forgeAPI {
	f := &forgeAPI{meStatus: 200}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/cli/config", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" {
			t.Error("GET /v1/cli/config no debe llevar token")
		}
		_ = json.NewEncoder(w).Encode(api.CLIConfig{Issuer: issuer, ClientID: "forge-cli"})
	})
	mux.HandleFunc("GET /v1/me", func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer access-") {
			w.WriteHeader(401)
			return
		}
		if f.meStatus != 200 {
			w.WriteHeader(f.meStatus)
			_ = json.NewEncoder(w).Encode(api.Problem{Type: f.meType, Status: f.meStatus})
			return
		}
		_ = json.NewEncoder(w).Encode(api.Me{ID: "p1", Email: "ana@forge.test", Name: "Ana Usuaria", Roles: []string{"forge-user"}})
	})
	mux.HandleFunc("POST /v1/devices", func(w http.ResponseWriter, r *http.Request) {
		var reg api.DeviceRegistration
		_ = json.NewDecoder(r.Body).Decode(&reg)
		f.mu.Lock()
		f.regs = append(f.regs, reg)
		f.mu.Unlock()
		_ = json.NewEncoder(w).Encode(api.Device{ID: "dev-1", Label: reg.Label, OS: reg.OS, Arch: reg.Arch})
	})
	f.Server = httptest.NewServer(mux)
	t.Cleanup(f.Close)
	return f
}

type recordUI struct {
	steps []login.Step
	code  auth.DeviceCode
}

func (u *recordUI) Step(s login.Step)                  { u.steps = append(u.steps, s) }
func (u *recordUI) ShowCode(c auth.DeviceCode, _ bool) { u.code = c }

func setup(t *testing.T) (*authtest.Keycloak, *forgeAPI, login.Deps) {
	t.Helper()
	k := authtest.New("forge-cli")
	t.Cleanup(k.Close)
	f := newForgeAPI(t, k.Issuer())
	dir := t.TempDir()
	db, err := statedb.Open(context.Background(), filepath.Join(dir, "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return k, f, login.Deps{
		ServerURL: f.URL, HTTP: http.DefaultClient, DB: db,
		Store:       credentials.NewStore(filepath.Join(dir, "credentials"), filepath.Join(dir, "credentials.lock")),
		MachineHash: func() (string, error) { return "hash-de-la-maquina", nil },
		DeviceLabel: "portatil", Now: time.Now,
	}
}

func TestLoginSavesCredentialsRegistersAndUnblocks(t *testing.T) {
	_, f, d := setup(t)
	ctx := context.Background()
	if err := queue.Block(ctx, d.DB, queue.BlockedSessionExpired, errors.New("401"), time.Now()); err != nil {
		t.Fatal(err)
	}
	var opened string
	d.OpenBrowser = func(u string) error { opened = u; return nil }
	ui := &recordUI{}

	res, err := login.Run(ctx, d, ui)
	if err != nil {
		t.Fatal(err)
	}
	if res.Email != "ana@forge.test" || res.DeviceID != "dev-1" {
		t.Fatalf("resultado: %+v", res)
	}
	if ui.code.UserCode != authtest.UserCode || opened != ui.code.BrowserURL() {
		t.Fatalf("código %+v, abierto %q", ui.code, opened)
	}
	c, err := d.Store.Load()
	if err != nil || c.RefreshToken != "refresh-1" || c.Email != "ana@forge.test" || c.ClientID != "forge-cli" {
		t.Fatalf("credenciales: %+v %v", c, err)
	}
	if id, _ := statedb.Get(ctx, d.DB, daemon.DeviceIDKey); id != "dev-1" {
		t.Fatalf("deviceId guardado: %q", id)
	}
	if b, _ := queue.ReadBlocked(ctx, d.DB); b != nil {
		t.Fatalf("sigue bloqueado: %+v", b)
	}
	if len(f.regs) != 1 || f.regs[0].DeviceID != nil || f.regs[0].MachineHash != "hash-de-la-maquina" {
		t.Fatalf("registro: %+v", f.regs)
	}

	// Segundo login: reutiliza el deviceId guardado (D123).
	if _, err := login.Run(ctx, d, &recordUI{}); err != nil {
		t.Fatal(err)
	}
	if len(f.regs) != 2 || f.regs[1].DeviceID == nil || *f.regs[1].DeviceID != "dev-1" {
		t.Fatalf("no reutilizó el deviceId: %+v", f.regs)
	}
}

func TestLoginWithoutRole(t *testing.T) {
	_, f, d := setup(t)
	f.meStatus, f.meType = 403, "urn:forge:no-access"
	_, err := login.Run(context.Background(), d, &recordUI{})
	if !errors.Is(err, login.ErrNoRole) {
		t.Fatalf("esperaba ErrNoRole: %v", err)
	}
	if _, err := d.Store.Load(); !errors.Is(err, credentials.ErrNotLoggedIn) {
		t.Fatal("sin rol no se guardan credenciales")
	}
	// Un 403 que no es de Forge no dice que falte el rol.
	f.meType = ""
	if _, err := login.Run(context.Background(), d, &recordUI{}); err == nil || errors.Is(err, login.ErrNoRole) {
		t.Fatalf("403 sin type: %v", err)
	}
}

// La API valida con otro issuer (p. ej. http frente a https): 401 a un token recién emitido.
func TestLoginTokenRejectedByAPI(t *testing.T) {
	_, f, d := setup(t)
	f.meStatus = 401
	_, err := login.Run(context.Background(), d, &recordUI{})
	if !errors.Is(err, login.ErrIssuerMismatch) {
		t.Fatalf("esperaba ErrIssuerMismatch: %v", err)
	}
}

func TestExplain(t *testing.T) {
	for _, err := range []error{context.Canceled, auth.ErrDenied, auth.ErrCodeExpired, auth.ErrOfflineNotAllowed, login.ErrNoRole, login.ErrIssuerMismatch, login.ErrServerUnreachable} {
		if msg := login.Explain(err); msg == "" || msg[:12] == "No se ha pod" {
			t.Errorf("sin mensaje propio para %v: %q", err, msg)
		}
	}
}
