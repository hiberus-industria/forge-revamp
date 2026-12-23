package cli

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"os"
	"time"

	"github.com/spf13/cobra"
	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"

	"github.com/hiberus-industria/forge/cli/internal/auth"
	"github.com/hiberus-industria/forge/cli/internal/browser"
	"github.com/hiberus-industria/forge/cli/internal/config"
	"github.com/hiberus-industria/forge/cli/internal/control"
	"github.com/hiberus-industria/forge/cli/internal/credentials"
	"github.com/hiberus-industria/forge/cli/internal/login"
	"github.com/hiberus-industria/forge/cli/internal/machine"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
	"github.com/hiberus-industria/forge/cli/internal/tui"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
)

func httpClient() *http.Client {
	return &http.Client{Timeout: 30 * time.Second, Transport: otelhttp.NewTransport(http.DefaultTransport)}
}

func newLoginCmd() *cobra.Command {
	var noBrowser bool
	cmd := &cobra.Command{
		Use:   "login",
		Short: "Inicia sesión con tu cuenta de Hiberus y registra este equipo",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) (err error) {
			l, err := openLocal()
			if err != nil {
				return err
			}
			db, err := statedb.Open(cmd.Context(), l.home.StateDB())
			if err != nil {
				return err
			}
			defer func() { err = errors.Join(err, db.Close()) }()
			if err := tui.RunLogin(cmd.Context(), os.Stdout, loginDeps(l, db, noBrowser)); err != nil {
				return err
			}
			if err := keepServer(l); err != nil {
				return err
			}
			// Con la sesión ya iniciada, el daemon puede leer y enviar.
			autoEnsure(cmd)
			return nil
		},
	}
	cmd.Flags().BoolVar(&noBrowser, "no-browser", false, "no abrir el navegador: solo mostrar la dirección y el código")
	return cmd
}

// keepServer deja en config.toml el servidor que llegó por FORGE_SERVER_URL, para
// que el daemon envíe a ese (D217), y reinicia el daemon si arrancó con otro. Va
// después del login: si la persona no ha podido entrar, no cambia nada.
func keepServer(l local) error {
	if config.ServerFromEnv() != "" {
		if err := config.SaveServerURL(l.home.Config(), l.server); err != nil {
			return fmt.Errorf("no se ha podido guardar el servidor en config.toml; ponlo a mano (server_url) y ejecuta forge setup: %w", err)
		}
	}
	// Con daemon.json ilegible no se sabe a dónde envía: se reinicia igual.
	// Sin daemon en marcha, la señal no hace nada.
	info, ok, err := control.ReadDaemonInfo(l.home)
	if err == nil && (!ok || info.Server == l.server) {
		return nil
	}
	return control.Send(l.home, control.Restart)
}

// loginDeps son las piezas del login (forge login y forge setup).
func loginDeps(l local, db *sql.DB, noBrowser bool) login.Deps {
	deps := login.Deps{
		ServerURL: l.server, HTTP: httpClient(), Store: l.credentials(), DB: db,
		MachineHash: machine.Hash, DeviceLabel: machine.Label(),
		DeviceOS: string(service.DetectPlatform()), Now: time.Now,
	}
	if !noBrowser {
		deps.OpenBrowser = browser.Open
	}
	return deps
}

func newLogoutCmd() *cobra.Command {
	return &cobra.Command{
		Use:         "logout",
		Short:       "Cierra la sesión en este equipo (lo pendiente se conserva)",
		Args:        cobra.NoArgs,
		Annotations: map[string]string{noEnsure: "true"},
		RunE: func(cmd *cobra.Command, _ []string) error {
			l, err := openLocal()
			if err != nil {
				return err
			}
			th := theme.Detect(os.Stdout)
			store := l.credentials()
			c, err := store.Load()
			if errors.Is(err, credentials.ErrNotLoggedIn) {
				theme.Print(os.Stdout, th.Muted.Render("No había ninguna sesión iniciada."))
				return nil
			}
			if err == nil {
				revoke(cmd.Context(), c)
			}
			// Credenciales ilegibles también se borran: no sirven a nadie.
			if err := store.WithLock(cmd.Context(), store.Delete); err != nil {
				return err
			}
			theme.Print(os.Stdout, th.OK.Render(theme.IconDone+" Sesión cerrada.")+
				th.Muted.Render(" Lo pendiente se enviará tras forge login."))
			return nil
		},
	}
}

// revoke cierra la sesión offline en Keycloak. Si falla (sin red), el
// refresh token caduca solo; borrar el fichero basta en el equipo.
func revoke(ctx context.Context, c credentials.Credentials) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	kc, err := auth.Discover(ctx, httpClient(), c.Issuer, c.ClientID)
	if err == nil {
		err = kc.Revoke(ctx, c.RefreshToken)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "forge: no se pudo revocar la sesión en Keycloak:", err)
	}
}
