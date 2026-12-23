package login_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/auth"
	"github.com/hiberus-industria/forge/cli/internal/auth/authtest"
	"github.com/hiberus-industria/forge/cli/internal/credentials"
	"github.com/hiberus-industria/forge/cli/internal/device"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/login"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

// forgeAPI es un servidor de Forge mínimo para el login.
type forgeAPI struct {
	*httptest.Server
	meStatus int
	meType   string
	email    string
	deviceID string // el que responde al registrar
	mu       sync.Mutex
	regs     []api.DeviceRegistration
}

func newForgeAPI(t *testing.T, issuer string) *forgeAPI {
	f := &forgeAPI{meStatus: 200, email: "ana@forge.test", deviceID: "dev-1"}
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
		_ = json.NewEncoder(w).Encode(api.Me{ID: "p1", Email: f.email, Name: "Ana Usuaria", Roles: []string{"forge-user"}})
	})
	mux.HandleFunc("POST /v1/devices", func(w http.ResponseWriter, r *http.Request) {
		var reg api.DeviceRegistration
		_ = json.NewDecoder(r.Body).Decode(&reg)
		f.mu.Lock()
		f.regs = append(f.regs, reg)
		f.mu.Unlock()
		_ = json.NewEncoder(w).Encode(api.Device{ID: f.deviceID, Label: reg.Label, OS: reg.OS, Arch: reg.Arch})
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
		DeviceLabel: "portatil", DeviceOS: "wsl", Now: time.Now,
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
	want := device.Registration{ID: "dev-1", Owner: "ana@forge.test", Server: f.URL}
	if reg, err := device.Load(ctx, d.DB); err != nil || reg != want {
		t.Fatalf("registro guardado: %+v %v", reg, err)
	}
	if b, _ := queue.ReadBlocked(ctx, d.DB); b != nil {
		t.Fatalf("sigue bloqueado: %+v", b)
	}
	if len(f.regs) != 1 || f.regs[0].DeviceID != nil || f.regs[0].MachineHash != "hash-de-la-maquina" || f.regs[0].OS != "wsl" {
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

// enqueue deja n usos en la cola.
func enqueue(t *testing.T, d login.Deps, n int) {
	t.Helper()
	var events []event.UsageEvent
	for i := range n {
		id, err := event.ID("fake", strconv.Itoa(i))
		if err != nil {
			t.Fatal(err)
		}
		events = append(events, event.UsageEvent{EventID: id, ParserRev: 1})
	}
	if _, err := queue.New(d.DB).Enqueue(context.Background(), events); err != nil {
		t.Fatal(err)
	}
}

// snapshot es lo que un login rechazado no puede tocar.
type snapshot struct {
	creds   credentials.Credentials
	reg     device.Registration
	pending int64
	blocked string
}

func snap(t *testing.T, d login.Deps) snapshot {
	t.Helper()
	ctx := context.Background()
	c, err := d.Store.Load()
	if err != nil {
		t.Fatal(err)
	}
	reg, err := device.Load(ctx, d.DB)
	if err != nil {
		t.Fatal(err)
	}
	st, err := queue.New(d.DB).Stats(ctx)
	if err != nil {
		t.Fatal(err)
	}
	b, err := queue.ReadBlocked(ctx, d.DB)
	if err != nil {
		t.Fatal(err)
	}
	s := snapshot{creds: c, reg: reg, pending: st.Pending}
	if b != nil {
		s.blocked = b.Reason
	}
	return s
}

// Quitar el dispositivo en Ajustes y volver a entrar: el servidor da otro id, el
// envío se reanuda y la cola sigue entera (D123).
func TestLoginAfterRemovingTheDeviceTakesTheNewOne(t *testing.T) {
	_, f, d := setup(t)
	ctx := context.Background()
	if _, err := login.Run(ctx, d, &recordUI{}); err != nil {
		t.Fatal(err)
	}
	enqueue(t, d, 3)
	if err := queue.Block(ctx, d.DB, queue.BlockedDeviceRevoked, errors.New("403"), time.Now()); err != nil {
		t.Fatal(err)
	}
	f.deviceID = "dev-2"
	if _, err := login.Run(ctx, d, &recordUI{}); err != nil {
		t.Fatal(err)
	}
	if s := snap(t, d); s.reg.ID != "dev-2" || s.pending != 3 || s.blocked != "" {
		t.Fatalf("tras entrar: %+v", s)
	}
}

func TestLoginWithAnotherAccountChangesNothing(t *testing.T) {
	_, f, d := setup(t)
	ctx := context.Background()
	if _, err := login.Run(ctx, d, &recordUI{}); err != nil {
		t.Fatal(err)
	}
	enqueue(t, d, 2)
	if err := queue.Block(ctx, d.DB, queue.BlockedSessionExpired, errors.New("invalid_grant"), time.Now()); err != nil {
		t.Fatal(err)
	}
	before := snap(t, d)

	f.email = "luis@forge.test"
	_, err := login.Run(ctx, d, &recordUI{})
	var other *login.OtherAccountError
	if !errors.As(err, &other) || other.Owner != "ana@forge.test" || other.Account != "luis@forge.test" {
		t.Fatalf("esperaba OtherAccountError: %v", err)
	}
	if after := snap(t, d); after != before || len(f.regs) != 1 {
		t.Fatalf("cambió algo:\nantes   %+v\ndespués %+v (registros %d)", before, after, len(f.regs))
	}
	for _, want := range []string{"ana@forge.test", "luis@forge.test", "forge uninstall --purge"} {
		if msg := login.Explain(err); !strings.Contains(msg, want) {
			t.Errorf("falta %q en %q", want, msg)
		}
	}

	// La misma cuenta, con el email en mayúsculas, entra.
	f.email = "ANA@Forge.Test"
	if _, err := login.Run(ctx, d, &recordUI{}); err != nil {
		t.Fatal(err)
	}
	if s := snap(t, d); s.blocked != "" || s.pending != 2 {
		t.Fatalf("tras entrar: %+v", s)
	}
}

func TestLoginToAnotherServerNeedsAnEmptyQueue(t *testing.T) {
	k, f, d := setup(t)
	ctx := context.Background()
	if _, err := login.Run(ctx, d, &recordUI{}); err != nil {
		t.Fatal(err)
	}
	enqueue(t, d, 2)
	before := snap(t, d)

	other := newForgeAPI(t, k.Issuer())
	d.ServerURL = other.URL
	ui := &recordUI{}
	_, err := login.Run(ctx, d, ui)
	var pending *login.OtherServerError
	if !errors.As(err, &pending) || pending.Pending != 2 || pending.Registered != f.URL {
		t.Fatalf("esperaba OtherServerError: %v", err)
	}
	if ui.code.UserCode != "" {
		t.Fatal("hizo entrar a la persona en vano")
	}
	if after := snap(t, d); after != before || len(other.regs) != 0 {
		t.Fatalf("cambió algo:\nantes   %+v\ndespués %+v", before, after)
	}
	for _, want := range []string{"2 usos pendientes", f.URL, other.URL} {
		if msg := login.Explain(err); !strings.Contains(msg, want) {
			t.Errorf("falta %q en %q", want, msg)
		}
	}

	// Con la cola vacía, sí.
	if _, err := d.DB.Exec("DELETE FROM outbox"); err != nil {
		t.Fatal(err)
	}
	if _, err := login.Run(ctx, d, &recordUI{}); err != nil {
		t.Fatal(err)
	}
	if s := snap(t, d); s.reg.Server != other.URL || s.creds.ServerURL != other.URL {
		t.Fatalf("tras entrar: %+v", s)
	}
}

// El daemon encola mientras la persona confirma en el navegador.
func TestLoginToAnotherServerChecksTheQueueAgainBeforeSaving(t *testing.T) {
	k, f, d := setup(t)
	ctx := context.Background()
	if _, err := login.Run(ctx, d, &recordUI{}); err != nil {
		t.Fatal(err)
	}
	before := snap(t, d)
	d.ServerURL = newForgeAPI(t, k.Issuer()).URL
	d.OpenBrowser = func(string) error { enqueue(t, d, 1); return nil }
	_, err := login.Run(ctx, d, &recordUI{})
	var pending *login.OtherServerError
	if !errors.As(err, &pending) || pending.Registered != f.URL {
		t.Fatalf("esperaba OtherServerError: %v", err)
	}
	if after := snap(t, d); after.creds != before.creds || after.reg != before.reg || after.pending != 1 {
		t.Fatalf("cambió algo: %+v", after)
	}
}

// Un registro de un CLI que no guardaba el dueño lo adopta quien entre.
func TestLoginAdoptsARegistrationWithoutOwner(t *testing.T) {
	_, f, d := setup(t)
	ctx := context.Background()
	if err := statedb.Set(ctx, d.DB, "device_id", "dev-1"); err != nil {
		t.Fatal(err)
	}
	enqueue(t, d, 1)
	if _, err := login.Run(ctx, d, &recordUI{}); err != nil {
		t.Fatal(err)
	}
	want := device.Registration{ID: "dev-1", Owner: "ana@forge.test", Server: f.URL}
	if s := snap(t, d); s.reg != want || s.pending != 1 {
		t.Fatalf("tras entrar: %+v", s)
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
	for _, err := range []error{context.Canceled, auth.ErrDenied, auth.ErrCodeExpired, auth.ErrOfflineNotAllowed, login.ErrNoRole, login.ErrIssuerMismatch, login.ErrServerUnreachable, &login.OtherAccountError{}, &login.OtherServerError{}} {
		if msg := login.Explain(err); msg == "" || msg[:12] == "No se ha pod" {
			t.Errorf("sin mensaje propio para %v: %q", err, msg)
		}
	}
}
