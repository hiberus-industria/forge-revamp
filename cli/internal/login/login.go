// Package login es el flujo de forge login (08 § Comandos), sin UI: descubre
// Keycloak por el servidor, hace el device flow, comprueba la cuenta, guarda
// las credenciales, registra el dispositivo (D123) y reanuda el envío.
// La UI (Bubble Tea o texto) recibe el progreso por la interfaz UI.
package login

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"runtime"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/auth"
	"github.com/hiberus-industria/forge/cli/internal/credentials"
	"github.com/hiberus-industria/forge/cli/internal/daemon"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

// Step es un paso del login, para la UI.
type Step int

// Pasos del login, en orden.
const (
	StepConnect Step = iota
	StepWaitBrowser
	StepCheckAccount
	StepRegisterDevice
)

// UI recibe el progreso. Sus métodos no deben bloquear.
type UI interface {
	Step(s Step)
	ShowCode(code auth.DeviceCode, browserOpened bool)
}

// Result es lo que muestra la UI al terminar.
type Result struct {
	Server      string
	Name, Email string
	DeviceID    string
	DeviceLabel string
}

// Deps son las piezas del flujo.
type Deps struct {
	ServerURL   string
	HTTP        *http.Client
	Store       credentials.Store
	DB          *sql.DB
	OpenBrowser func(url string) error // nil: no abrir
	MachineHash func() (string, error)
	DeviceLabel string
	Now         func() time.Time
}

// Errores esperados, para explicarlos en la UI.
var (
	// ErrIssuerMismatch: Keycloak dio un token que la API no acepta (401).
	ErrIssuerMismatch = errors.New("the server rejected the new token")
	// ErrNoRole: la cuenta no tiene ningún rol de Forge (403).
	ErrNoRole = errors.New("the account has no Forge role")
	// ErrServerUnreachable: no se pudo leer GET /v1/cli/config.
	ErrServerUnreachable = errors.New("cannot reach the Forge server")
)

// Run hace el login completo.
func Run(ctx context.Context, d Deps, ui UI) (Result, error) {
	ui.Step(StepConnect)
	cfg, err := api.New(d.ServerURL, nil).CLIConfig(ctx)
	if err != nil {
		return Result{}, fmt.Errorf("%w (%s): %w", ErrServerUnreachable, d.ServerURL, err)
	}
	kc, err := auth.Discover(ctx, d.HTTP, cfg.Issuer, cfg.ClientID)
	if err != nil {
		return Result{}, err
	}
	code, err := kc.StartDevice(ctx)
	if err != nil {
		return Result{}, err
	}
	opened := d.OpenBrowser != nil && d.OpenBrowser(code.BrowserURL()) == nil
	ui.ShowCode(code, opened)
	ui.Step(StepWaitBrowser)
	tok, err := kc.WaitDevice(ctx, code)
	if err != nil {
		return Result{}, err
	}

	ui.Step(StepCheckAccount)
	client := api.New(d.ServerURL, api.StaticToken(tok.AccessToken))
	me, err := client.Me(ctx)
	switch {
	case errors.Is(err, api.ErrUnauthorized):
		return Result{}, fmt.Errorf("%w (issuer %s): %w", ErrIssuerMismatch, cfg.Issuer, err)
	case errors.Is(err, api.ErrForbidden):
		return Result{}, fmt.Errorf("%w: %w", ErrNoRole, err)
	case err != nil:
		return Result{}, err
	}
	creds := credentials.Credentials{
		ServerURL: d.ServerURL, Issuer: cfg.Issuer, ClientID: cfg.ClientID,
		AccessToken: tok.AccessToken, RefreshToken: tok.RefreshToken, Expiry: tok.Expiry,
		Email: me.Email, Name: me.Name, LoggedInAt: d.Now().UTC(),
	}
	if err := d.Store.WithLock(ctx, func() error { return d.Store.Save(creds) }); err != nil {
		return Result{}, err
	}

	ui.Step(StepRegisterDevice)
	dev, err := register(ctx, d, client)
	if err != nil {
		return Result{}, err
	}
	// El envío se reanuda: la cola se conservó durante el bloqueo.
	if err := queue.Unblock(ctx, d.DB); err != nil {
		return Result{}, err
	}
	return Result{Server: d.ServerURL, Name: me.Name, Email: me.Email, DeviceID: dev.ID, DeviceLabel: dev.Label}, nil
}

// register registra el dispositivo de forma idempotente (D123): reutiliza el
// deviceId guardado o casa por el hash del id de máquina.
func register(ctx context.Context, d Deps, client *api.Client) (api.Device, error) {
	hash, err := d.MachineHash()
	if err != nil {
		return api.Device{}, err
	}
	reg := api.DeviceRegistration{Label: d.DeviceLabel, OS: runtime.GOOS, Arch: runtime.GOARCH, MachineHash: hash}
	saved, err := statedb.Get(ctx, d.DB, daemon.DeviceIDKey)
	switch {
	case err == nil:
		reg.DeviceID = &saved
	case !errors.Is(err, statedb.ErrNotFound):
		return api.Device{}, err
	}
	dev, err := client.RegisterDevice(ctx, reg)
	if err != nil {
		return api.Device{}, err
	}
	if err := statedb.Set(ctx, d.DB, daemon.DeviceIDKey, dev.ID); err != nil {
		return api.Device{}, err
	}
	return dev, nil
}

// Explain traduce un error del login a un mensaje para la persona.
func Explain(err error) string {
	switch {
	case errors.Is(err, context.Canceled):
		return "Login cancelado."
	case errors.Is(err, ErrServerUnreachable):
		return "No se puede conectar con el servidor de Forge. Comprueba la red o FORGE_SERVER_URL / server_url en ~/forge/config.toml."
	case errors.Is(err, auth.ErrDenied):
		return "Has rechazado el acceso en el navegador."
	case errors.Is(err, auth.ErrCodeExpired):
		return "El código ha caducado antes de confirmarlo. Vuelve a ejecutar forge login."
	case errors.Is(err, auth.ErrOfflineNotAllowed):
		return "Keycloak no permite sesiones offline a tu cuenta (rol offline_access del realm). Avisa a quien gestiona Forge."
	case errors.Is(err, ErrNoRole):
		return "Tu cuenta no tiene acceso a Forge: pide el rol forge-user a quien gestiona Forge."
	case errors.Is(err, ErrIssuerMismatch):
		return "El servidor no acepta el token de Keycloak (el issuer no coincide). Avisa a quien gestiona Forge."
	}
	return "No se ha podido iniciar sesión: " + err.Error()
}
