// Package login es el flujo de forge login (08 § Comandos), sin UI: descubre
// Keycloak por el servidor, hace el device flow, comprueba la cuenta y que este
// centro Forge sea suyo y de ese servidor (D217), guarda las credenciales,
// registra el dispositivo (D123) y reanuda el envío.
// La UI (Bubble Tea o texto) recibe el progreso por la interfaz UI.
package login

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"runtime"
	"strings"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/auth"
	"github.com/hiberus-industria/forge/cli/internal/credentials"
	"github.com/hiberus-industria/forge/cli/internal/device"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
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
	DeviceOS    string // darwin, linux, windows o wsl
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

// OtherAccountError indica que este centro Forge es de otra persona (D217).
type OtherAccountError struct{ Owner, Account string }

func (e *OtherAccountError) Error() string {
	return "this Forge home belongs to another account"
}

// OtherServerError indica que quedan usos por enviar al servidor en el que está dado de
// alta el dispositivo, y el login es hacia otro (D217).
type OtherServerError struct {
	Registered, Requested string
	Pending               int64
}

func (e *OtherServerError) Error() string {
	return fmt.Sprintf("%d queued events belong to %s", e.Pending, e.Registered)
}

// Run hace el login completo.
func Run(ctx context.Context, d Deps, ui UI) (Result, error) {
	ui.Step(StepConnect)
	// Se comprueba ya para no hacer entrar a nadie en vano, y otra vez antes de
	// guardar: mientras tanto el daemon puede haber encolado más.
	if err := checkServer(ctx, d); err != nil {
		return Result{}, err
	}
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
	case errors.Is(err, api.ErrNoAccess):
		return Result{}, fmt.Errorf("%w: %w", ErrNoRole, err)
	case err != nil:
		return Result{}, err
	}
	if err := checkOwner(ctx, d, me.Email); err != nil {
		return Result{}, err
	}
	if err := checkServer(ctx, d); err != nil {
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
	dev, err := register(ctx, d, client, me.Email)
	if err != nil {
		return Result{}, err
	}
	// El envío se reanuda: la cola se conservó durante el bloqueo.
	if err := queue.Unblock(ctx, d.DB); err != nil {
		return Result{}, err
	}
	return Result{Server: d.ServerURL, Name: me.Name, Email: me.Email, DeviceID: dev.ID, DeviceLabel: dev.Label}, nil
}

// checkOwner no deja entrar con otra cuenta: lo que hay en la cola es de quien
// dio de alta el dispositivo. Un registro sin dueño lo adopta quien entre.
func checkOwner(ctx context.Context, d Deps, email string) error {
	reg, err := device.Load(ctx, d.DB)
	if err != nil {
		return err
	}
	if reg.Owner != "" && !strings.EqualFold(reg.Owner, email) {
		return &OtherAccountError{Owner: reg.Owner, Account: email}
	}
	return nil
}

// checkServer no deja cambiar de servidor con usos pendientes para el anterior.
func checkServer(ctx context.Context, d Deps) error {
	reg, err := device.Load(ctx, d.DB)
	if err != nil {
		return err
	}
	if reg.Server == "" || reg.Server == d.ServerURL {
		return nil
	}
	st, err := queue.New(d.DB).Stats(ctx)
	if err != nil {
		return err
	}
	if st.Pending > 0 {
		return &OtherServerError{Registered: reg.Server, Requested: d.ServerURL, Pending: st.Pending}
	}
	return nil
}

// register registra el dispositivo de forma idempotente (D123): reutiliza el
// deviceId guardado o casa por el hash del id de máquina. Lo guarda con su dueño
// y su servidor.
func register(ctx context.Context, d Deps, client *api.Client, owner string) (api.Device, error) {
	hash, err := d.MachineHash()
	if err != nil {
		return api.Device{}, err
	}
	reg := api.DeviceRegistration{Label: d.DeviceLabel, OS: d.DeviceOS, Arch: runtime.GOARCH, MachineHash: hash}
	saved, err := device.Load(ctx, d.DB)
	if err != nil {
		return api.Device{}, err
	}
	if saved.ID != "" {
		reg.DeviceID = &saved.ID
	}
	dev, err := client.RegisterDevice(ctx, reg)
	if err != nil {
		return api.Device{}, err
	}
	if err := device.Save(ctx, d.DB, device.Registration{ID: dev.ID, Owner: owner, Server: d.ServerURL}); err != nil {
		return api.Device{}, err
	}
	return dev, nil
}

// Explain traduce un error del login a un mensaje para la persona.
func Explain(err error) string {
	var account *OtherAccountError
	var server *OtherServerError
	switch {
	case errors.As(err, &account):
		return "Forge está instalado en este equipo para " + account.Owner + " y has entrado como " + account.Account +
			". Entra con la primera cuenta o, para usar otra, ejecuta antes forge uninstall --purge (borra también lo que quede por enviar) y vuelve a instalar Forge."
	case errors.As(err, &server):
		return "Hay " + theme.Count(server.Pending, "uso pendiente", "usos pendientes") + " de enviar a " + server.Registered +
			" y vas a entrar en " + server.Requested + ". Para enviarlos, vuelve a poner el primero (FORGE_SERVER_URL o server_url en ~/forge/config.toml), ejecuta forge login y espera a que forge status no cuente ninguno. Para borrarlos, ejecuta forge uninstall --purge y vuelve a instalar Forge."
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
		return queue.NoAccessText + "."
	case errors.Is(err, ErrIssuerMismatch):
		return "El servidor no acepta el token de Keycloak (el issuer no coincide). Avisa a quien gestiona Forge."
	}
	return "No se ha podido iniciar sesión: " + err.Error()
}
