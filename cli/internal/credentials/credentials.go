// Package credentials guarda la sesión del CLI en ~/forge/state/credentials
// (D64): cifrada con DPAPI en Windows y con permisos 0600 en macOS y Linux.
//
// Solo el daemon refresca el token (08 § Centro Forge): el refresco va bajo
// un lock de fichero en state/, relee las credenciales dentro del lock y solo
// llama a Keycloak si siguen a punto de caducar. Así dos procesos no rotan el
// refresh token a la vez.
package credentials

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/gofrs/flock"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/auth"
)

// ErrNotLoggedIn indica que no hay credenciales guardadas. Cumple errors.Is con
// api.ErrSessionExpired: para el envío es lo mismo, hace falta forge login.
var ErrNotLoggedIn = fmt.Errorf("%w: not logged in", api.ErrSessionExpired)

// ErrUnreadable indica que el fichero existe pero no se puede descifrar ni leer (p. ej.
// copiado de otro usuario o equipo en Windows).
var ErrUnreadable = errors.New("credentials are unreadable")

// ErrOtherServer indica que la sesión guardada es de otro servidor (D217): su
// token no se manda a este. No para el envío: pasa entre que forge login cambia
// de servidor y el daemon se reinicia, y si alguien edita server_url sin entrar.
var ErrOtherServer = errors.New("the saved session belongs to another server")

// Credentials es la sesión guardada. Nunca se registra ni se envía.
type Credentials struct {
	ServerURL    string    `json:"serverUrl"`
	Issuer       string    `json:"issuer"`
	ClientID     string    `json:"clientId"`
	AccessToken  string    `json:"accessToken"`
	RefreshToken string    `json:"refreshToken"`
	Expiry       time.Time `json:"expiry"`
	Email        string    `json:"email,omitempty"`
	Name         string    `json:"name,omitempty"`
	LoggedInAt   time.Time `json:"loggedInAt"`
}

// For comprueba que la sesión es de server ("" en cualquiera de los dos: no se sabe).
func (c Credentials) For(server string) error {
	if server != "" && c.ServerURL != "" && c.ServerURL != server {
		return fmt.Errorf("%w (%s, not %s)", ErrOtherServer, c.ServerURL, server)
	}
	return nil
}

// Store es el fichero de credenciales y su lock.
type Store struct {
	path, lockPath string
}

// NewStore usa los ficheros de credenciales y lock indicados (home.Credentials
// y home.CredentialsLock).
func NewStore(path, lockPath string) Store { return Store{path: path, lockPath: lockPath} }

// Load lee las credenciales.
func (s Store) Load() (Credentials, error) {
	raw, err := os.ReadFile(s.path)
	if errors.Is(err, fs.ErrNotExist) {
		return Credentials{}, ErrNotLoggedIn
	}
	if err != nil {
		return Credentials{}, fmt.Errorf("read credentials: %w", err)
	}
	plain, err := unseal(raw)
	if err != nil {
		return Credentials{}, fmt.Errorf("%w: %w", ErrUnreadable, err)
	}
	var c Credentials
	if err := json.Unmarshal(plain, &c); err != nil {
		return Credentials{}, fmt.Errorf("%w: %w", ErrUnreadable, err)
	}
	return c, nil
}

// Save escribe las credenciales de forma atómica (fichero temporal 0600 en la
// misma carpeta y rename): un lector nunca ve un fichero a medias.
func (s Store) Save(c Credentials) error {
	plain, err := json.Marshal(c)
	if err != nil {
		return fmt.Errorf("encode credentials: %w", err)
	}
	sealed, err := seal(plain)
	if err != nil {
		return fmt.Errorf("protect credentials: %w", err)
	}
	dir := filepath.Dir(s.path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create %s: %w", dir, err)
	}
	tmp, err := os.CreateTemp(dir, ".credentials-*")
	if err != nil {
		return fmt.Errorf("create temp credentials: %w", err)
	}
	tmpName := tmp.Name()
	defer func() { _ = os.Remove(tmpName) }() // no-op tras el rename
	// CreateTemp ya crea con 0600; Chmod lo asegura. En Windows protege DPAPI.
	if !isWindows() {
		if err := tmp.Chmod(0o600); err != nil {
			_ = tmp.Close()
			return fmt.Errorf("restrict credentials: %w", err)
		}
	}
	if _, err := tmp.Write(sealed); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("write credentials: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("sync credentials: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("close credentials: %w", err)
	}
	if err := os.Rename(tmpName, s.path); err != nil {
		return fmt.Errorf("replace credentials: %w", err)
	}
	return nil
}

// Delete borra las credenciales (no falla si no hay).
func (s Store) Delete() error {
	if err := os.Remove(s.path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("delete credentials: %w", err)
	}
	return nil
}

// WithLock ejecuta fn con el lock de credenciales tomado (entre procesos).
func (s Store) WithLock(ctx context.Context, fn func() error) error {
	l := flock.New(s.lockPath, flock.SetPermissions(0o600))
	ok, err := l.TryLockContext(ctx, 100*time.Millisecond)
	if err != nil {
		return fmt.Errorf("lock credentials: %w", err)
	}
	if !ok {
		return errors.New("lock credentials: not acquired")
	}
	defer func() { _ = l.Unlock() }()
	return fn()
}

// Refresher renueva un token (auth.Client.Refresh). Devuelve un error que
// cumple errors.Is(err, auth.ErrInvalidGrant) si el refresh token ya no vale.
type Refresher func(ctx context.Context, c Credentials) (auth.Token, error)

// refreshMargin: se renueva el access token si le queda menos que esto.
const refreshMargin = time.Minute

// renewEvery separa dos renovaciones forzadas seguidas: si el servidor rechaza
// también el token recién renovado, pedir otro en cada petición no lo arregla.
const renewEvery = 15 * time.Minute

// DaemonSource es la fuente de token del daemon: el único proceso que refresca.
// Relee el fichero en cada llamada, así ve al momento un forge login nuevo.
type DaemonSource struct {
	Store Store
	// Server es el servidor al que va el token.
	Server  string
	Refresh Refresher
	Now     func() time.Time

	mu sync.Mutex
	// renewed es el último token renovado a la fuerza y renewedAt, cuándo.
	renewed   string
	renewedAt time.Time
}

var (
	_ api.TokenSource = (*DaemonSource)(nil)
	_ api.Renewer     = (*DaemonSource)(nil)
)

// Token devuelve un access token vigente, refrescándolo si hace falta.
func (d *DaemonSource) Token(ctx context.Context) (string, error) {
	c, err := d.Store.Load()
	if err != nil {
		return "", err
	}
	if err := c.For(d.Server); err != nil {
		return "", err
	}
	if d.fresh(c) {
		return c.AccessToken, nil
	}
	return d.refresh(ctx, d.fresh)
}

// Renew renueva un token vigente que el servidor ha rechazado (401), también
// bajo el lock. Si mientras tanto hay otro guardado (otro refresco o un forge
// login), devuelve ese. Si el rechazado ya salió de una renovación reciente,
// lo devuelve tal cual.
func (d *DaemonSource) Renew(ctx context.Context, rejected string) (string, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if rejected == d.renewed && d.now().Sub(d.renewedAt) < renewEvery {
		return rejected, nil
	}
	tok, err := d.refresh(ctx, func(c Credentials) bool { return c.AccessToken != rejected && d.fresh(c) })
	if err != nil {
		return "", err
	}
	d.renewed, d.renewedAt = tok, d.now()
	return tok, nil
}

// refresh renueva el token bajo el lock, salvo que el guardado ya valga.
func (d *DaemonSource) refresh(ctx context.Context, valid func(Credentials) bool) (string, error) {
	var tok string
	err := d.Store.WithLock(ctx, func() error {
		// Otro proceso pudo refrescar mientras se esperaba el lock.
		cur, err := d.Store.Load()
		if err != nil {
			return err
		}
		if err := cur.For(d.Server); err != nil {
			return err
		}
		if valid(cur) {
			tok = cur.AccessToken
			return nil
		}
		t, err := d.Refresh(ctx, cur)
		if errors.Is(err, auth.ErrInvalidGrant) {
			// Sin refresco posible: se para el envío sin perder la cola (08 § Daemon).
			return fmt.Errorf("%w: %w", api.ErrSessionExpired, err)
		}
		if err != nil {
			return err
		}
		cur.AccessToken, cur.RefreshToken, cur.Expiry = t.AccessToken, t.RefreshToken, t.Expiry
		if err := d.Store.Save(cur); err != nil {
			return err
		}
		tok = cur.AccessToken
		return nil
	})
	return tok, err
}

func (d *DaemonSource) fresh(c Credentials) bool {
	return c.AccessToken != "" && d.now().Add(refreshMargin).Before(c.Expiry)
}

func (d *DaemonSource) now() time.Time {
	if d.Now != nil {
		return d.Now()
	}
	return time.Now()
}

// CurrentSource da el access token vigente sin refrescarlo (08 § Centro
// Forge: solo el daemon refresca). Si ha caducado, la API responde 401.
type CurrentSource struct {
	Store Store
	// Server es el servidor al que va el token.
	Server string
}

var _ api.TokenSource = CurrentSource{}

// Token devuelve el access token guardado.
func (s CurrentSource) Token(context.Context) (string, error) {
	c, err := s.Store.Load()
	if err != nil {
		return "", err
	}
	if err := c.For(s.Server); err != nil {
		return "", err
	}
	return c.AccessToken, nil
}
