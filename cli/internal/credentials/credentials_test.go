package credentials_test

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/auth"
	"github.com/hiberus-industria/forge/cli/internal/auth/authtest"
	"github.com/hiberus-industria/forge/cli/internal/credentials"
)

func store(dir string) credentials.Store {
	return credentials.NewStore(filepath.Join(dir, "credentials"), filepath.Join(dir, "credentials.lock"))
}

// refresher es el que monta el daemon: discovery del issuer guardado y refresh.
func refresher(ctx context.Context, c credentials.Credentials) (auth.Token, error) {
	cl, err := auth.Discover(ctx, http.DefaultClient, c.Issuer, c.ClientID)
	if err != nil {
		return auth.Token{}, err
	}
	return cl.Refresh(ctx, c.RefreshToken)
}

func stale(k *authtest.Keycloak) credentials.Credentials {
	return credentials.Credentials{
		Issuer: k.Issuer(), ClientID: "forge-cli",
		AccessToken: "access-0", RefreshToken: "refresh-0",
		Expiry: time.Now().Add(10 * time.Second), // dentro del margen: toca refrescar
	}
}

func TestSaveLoadAndPermissions(t *testing.T) {
	dir := t.TempDir()
	s := store(dir)
	if _, err := s.Load(); !errors.Is(err, credentials.ErrNotLoggedIn) || !errors.Is(err, api.ErrSessionExpired) {
		t.Fatalf("sin fichero: %v", err)
	}
	want := credentials.Credentials{AccessToken: "secreto-a", RefreshToken: "secreto-r", Email: "ana@forge.test"}
	if err := s.Save(want); err != nil {
		t.Fatal(err)
	}
	got, err := s.Load()
	if err != nil || got.AccessToken != want.AccessToken || got.Email != want.Email {
		t.Fatalf("roundtrip: %+v %v", got, err)
	}
	if runtime.GOOS != "windows" {
		fi, err := os.Stat(filepath.Join(dir, "credentials"))
		if err != nil {
			t.Fatal(err)
		}
		if fi.Mode().Perm() != 0o600 {
			t.Fatalf("permisos %v, esperaba 0600 (ilegible para otros usuarios)", fi.Mode().Perm())
		}
	}
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".credentials-") {
			t.Fatalf("quedó un temporal: %s", e.Name())
		}
	}
	if err := s.Delete(); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Load(); !errors.Is(err, credentials.ErrNotLoggedIn) {
		t.Fatalf("tras borrar: %v", err)
	}
}

func TestDaemonSourceRefreshes(t *testing.T) {
	k := authtest.New("forge-cli")
	defer k.Close()
	s := store(t.TempDir())
	if err := s.Save(stale(k)); err != nil {
		t.Fatal(err)
	}
	src := &credentials.DaemonSource{Store: s, Refresh: refresher}
	tok, err := src.Token(context.Background())
	if err != nil || tok != "access-1" {
		t.Fatalf("refresco: %q %v", tok, err)
	}
	saved, _ := s.Load()
	if saved.RefreshToken != "refresh-1" {
		t.Fatalf("no guardó el refresh token rotado: %+v", saved)
	}
	// Vigente: no vuelve a refrescar.
	if tok, _ := src.Token(context.Background()); tok != "access-1" || k.Refreshes.Load() != 1 {
		t.Fatalf("refrescó un token vigente: %q, %d", tok, k.Refreshes.Load())
	}
}

func TestDaemonSourceInvalidGrant(t *testing.T) {
	k := authtest.New("forge-cli")
	defer k.Close()
	k.InvalidGrant.Store(true)
	s := store(t.TempDir())
	if err := s.Save(stale(k)); err != nil {
		t.Fatal(err)
	}
	_, err := (&credentials.DaemonSource{Store: s, Refresh: refresher}).Token(context.Background())
	if !errors.Is(err, api.ErrSessionExpired) || !errors.Is(err, auth.ErrInvalidGrant) {
		t.Fatalf("esperaba sesión caducada por invalid_grant: %v", err)
	}
	// Las credenciales no se tocan: forge status sigue sabiendo quién era.
	if c, _ := s.Load(); c.RefreshToken != "refresh-0" {
		t.Fatalf("cambió las credenciales: %+v", c)
	}
}

// Un 401 a un token vigente lo renueva; si el servidor rechaza también el
// nuevo, no se pide otro hasta pasado un rato.
func TestDaemonSourceRenewsRejectedToken(t *testing.T) {
	ctx := context.Background()
	k := authtest.New("forge-cli")
	defer k.Close()
	k.TokenTTL = time.Hour
	s := store(t.TempDir())
	c := stale(k)
	c.Expiry = time.Now().Add(time.Hour)
	if err := s.Save(c); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	src := &credentials.DaemonSource{Store: s, Refresh: refresher, Now: func() time.Time { return now }}
	if tok, err := src.Renew(ctx, "access-0"); err != nil || tok != "access-1" {
		t.Fatalf("renovar: %q %v", tok, err)
	}
	if saved, _ := s.Load(); saved.AccessToken != "access-1" || saved.RefreshToken != "refresh-1" {
		t.Fatalf("no guardó lo renovado: %+v", saved)
	}
	// Otra petición que salió con el viejo usa el que ya hay.
	if tok, err := src.Renew(ctx, "access-0"); err != nil || tok != "access-1" || k.Refreshes.Load() != 1 {
		t.Fatalf("con otro guardado: %q %v, %d refrescos", tok, err, k.Refreshes.Load())
	}
	if tok, err := src.Renew(ctx, "access-1"); err != nil || tok != "access-1" || k.Refreshes.Load() != 1 {
		t.Fatalf("recién renovado: %q %v, %d refrescos", tok, err, k.Refreshes.Load())
	}
	now = now.Add(16 * time.Minute)
	if tok, err := src.Renew(ctx, "access-1"); err != nil || tok != "access-2" {
		t.Fatalf("pasado un rato: %q %v", tok, err)
	}
	k.InvalidGrant.Store(true)
	now = now.Add(16 * time.Minute)
	if _, err := src.Renew(ctx, "access-2"); !errors.Is(err, api.ErrSessionExpired) {
		t.Fatalf("invalid_grant: %v", err)
	}
}

// Dos procesos con el token a punto de caducar: solo uno llama a Keycloak; el
// otro espera el lock, relee y usa el token nuevo.
func TestTwoProcessesDoNotRefreshTogether(t *testing.T) {
	k := authtest.New("forge-cli")
	defer k.Close()
	k.RefreshDelay = 500 * time.Millisecond
	dir := t.TempDir()
	if err := store(dir).Save(stale(k)); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	out := make([]string, 2)
	errs := make([]error, 2)
	for i := range 2 {
		wg.Go(func() {
			cmd := exec.Command(os.Args[0], "-test.run=^TestHelperProcessToken$")
			cmd.Env = append(os.Environ(), "FORGE_TEST_HELPER=1", "FORGE_TEST_DIR="+dir)
			b, err := cmd.CombinedOutput()
			out[i], errs[i] = strings.TrimSpace(string(b)), err
		})
	}
	wg.Wait()
	for i := range 2 {
		if errs[i] != nil {
			t.Fatalf("proceso %d: %v\n%s", i, errs[i], out[i])
		}
		if !strings.Contains(out[i], "token=access-1") {
			t.Fatalf("proceso %d no usó el token refrescado: %s", i, out[i])
		}
	}
	if n := k.Refreshes.Load(); n != 1 {
		t.Fatalf("refrescos = %d, esperaba 1", n)
	}
}

// TestHelperProcessToken es el cuerpo de cada proceso del test anterior.
func TestHelperProcessToken(t *testing.T) {
	if os.Getenv("FORGE_TEST_HELPER") != "1" {
		t.Skip("solo como subproceso")
	}
	src := &credentials.DaemonSource{Store: store(os.Getenv("FORGE_TEST_DIR")), Refresh: refresher}
	tok, err := src.Token(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	fmt.Println("token=" + tok)
}

// Entre un forge login en otro servidor y el reinicio del daemon, este sigue con
// el anterior: el token nuevo no le llega, ni se renueva, ni para el envío (D217).
func TestSourcesDoNotGiveATokenOfAnotherServer(t *testing.T) {
	ctx := context.Background()
	s := store(t.TempDir())
	c := credentials.Credentials{ServerURL: "https://b", AccessToken: "token-b", Expiry: time.Now().Add(time.Hour)}
	if err := s.Save(c); err != nil {
		t.Fatal(err)
	}
	refresh := func(context.Context, credentials.Credentials) (auth.Token, error) {
		t.Error("no debe renovar la sesión de otro servidor")
		return auth.Token{}, errors.New("unexpected")
	}
	a := &credentials.DaemonSource{Store: s, Server: "https://a", Refresh: refresh}
	for name, get := range map[string]func() (string, error){
		"Token":   func() (string, error) { return a.Token(ctx) },
		"Renew":   func() (string, error) { return a.Renew(ctx, "token-a") },
		"Current": func() (string, error) { return credentials.CurrentSource{Store: s, Server: "https://a"}.Token(ctx) },
	} {
		tok, err := get()
		if tok != "" || !errors.Is(err, credentials.ErrOtherServer) || errors.Is(err, api.ErrSessionExpired) {
			t.Errorf("%s = %q, %v", name, tok, err)
		}
	}
	b := &credentials.DaemonSource{Store: s, Server: "https://b", Refresh: refresh}
	if tok, err := b.Token(ctx); err != nil || tok != "token-b" {
		t.Fatalf("su servidor: %q, %v", tok, err)
	}
}
