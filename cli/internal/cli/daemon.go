package cli

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/charmbracelet/x/term"
	"github.com/spf13/cobra"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/auth"
	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/fake"
	"github.com/hiberus-industria/forge/cli/internal/credentials"
	"github.com/hiberus-industria/forge/cli/internal/daemon"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/logfile"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
	"github.com/hiberus-industria/forge/cli/internal/telemetry"
)

func newDaemonCmd(version string) *cobra.Command {
	var (
		interval     time.Duration
		fakeProvider string
		fakeTool     string
		fakeCount    int
		once         bool
		ensure       bool
		idleExit     time.Duration
	)
	cmd := &cobra.Command{
		Use:         "daemon",
		Short:       "Proceso de fondo: lee, encola y envía el uso (lo lanza el servicio)",
		Args:        cobra.NoArgs,
		Annotations: map[string]string{noEnsure: "true"},
		RunE: func(cmd *cobra.Command, _ []string) error {
			if ensure {
				return ensureDaemon(cmd.Context())
			}
			ctx, stop := signal.NotifyContext(cmd.Context(), os.Interrupt, syscall.SIGTERM)
			defer stop()
			reg := collectors()
			if fakeProvider != "" {
				g := fake.NewGenerator(fakeProvider, fakeCount)
				g.Tool = fakeTool
				reg = append(reg, g)
			}
			if !cmd.Flags().Changed("idle-exit") && service.DetectPlatform() == service.WSL {
				idleExit = wslIdleExit
			}
			return runDaemon(ctx, version, reg, daemonOpts{interval: interval, once: once, idleExit: idleExit})
		},
	}
	cmd.Flags().BoolVar(&ensure, "ensure", false, "arranca el daemon en segundo plano si no está corriendo")
	cmd.Flags().DurationVar(&interval, "interval", time.Minute, "tiempo entre pasadas")
	cmd.Flags().BoolVar(&once, "once", false, "una sola pasada y salir")
	cmd.Flags().DurationVar(&idleExit, "idle-exit", 0, "se para tras este tiempo sin uso en las fuentes (WSL: 30m)")
	_ = cmd.Flags().MarkHidden("idle-exit")
	// Solo para desarrollo y pruebas (P1.3b1): consumos sintéticos.
	cmd.Flags().StringVar(&fakeProvider, "fake-collector", "", "genera consumos falsos de este proveedor")
	cmd.Flags().IntVar(&fakeCount, "fake-count", 1, "consumos falsos por pasada")
	// p. ej. claude_code: así los consumos falsos pasan el filtro por canal (D58) en desarrollo.
	cmd.Flags().StringVar(&fakeTool, "fake-tool", fake.Kind, "tool.kind de los consumos falsos")
	_ = cmd.Flags().MarkHidden("interval")
	_ = cmd.Flags().MarkHidden("fake-collector")
	_ = cmd.Flags().MarkHidden("fake-tool")
	_ = cmd.Flags().MarkHidden("fake-count")
	return cmd
}

// wslIdleExit: en WSL el daemon se para tras 30 min sin uso para no mantener
// encendida la máquina virtual (08 § Servicio sin administrador).
const wslIdleExit = 30 * time.Minute

// exitAlreadyRunning es el código de salida si otro daemon tiene el lock. No
// es 0 a propósito: systemd (Restart=on-failure) lo reintenta y toma el
// relevo cuando el otro termine; launchd y el supervisor relanzan igual.
const exitAlreadyRunning = 3

type daemonOpts struct {
	interval time.Duration
	once     bool
	idleExit time.Duration
}

func runDaemon(ctx context.Context, version string, reg collect.Registry, o daemonOpts) (err error) {
	l, err := openLocal()
	if err != nil {
		return err
	}
	// Un solo daemon por centro: el lock lo suelta el SO si el proceso muere.
	lock, err := service.TryLock(l.home.DaemonLock())
	if errors.Is(err, service.ErrLocked) {
		return exitCode{code: exitAlreadyRunning, err: errors.New("another forge daemon is already running")}
	}
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, lock.Unlock()) }()

	logs := logfile.New(l.home.Logs(), "daemon")
	defer func() { _ = logs.Close() }()
	var out io.Writer = logs
	if term.IsTerminal(os.Stderr.Fd()) {
		out = io.MultiWriter(logs, os.Stderr)
	}
	log, shutdown, err := telemetry.Setup(ctx, version, out, slog.LevelInfo)
	if err != nil {
		return err
	}
	defer func() {
		sctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		err = errors.Join(err, shutdown(sctx))
	}()

	db, err := statedb.Open(ctx, l.home.StateDB())
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, db.Close()) }()

	// El daemon es el único proceso que refresca el token (08 § Centro Forge).
	tokens := &credentials.DaemonSource{Store: l.credentials(), Refresh: refresh}
	client := api.New(l.server, tokens)
	d, err := daemon.New(daemon.Config{
		DB: db, API: client, Ingester: client, Version: version, Log: log,
		Collectors: reg, Env: l.collectEnv(), Policy: l.cfg.Policy(), IdleExit: o.idleExit,
	})
	if err != nil {
		return err
	}
	log.InfoContext(ctx, "daemon started", "version", version, "server", l.server, "home", l.home.Root(),
		"pid", os.Getpid(), "idle_exit", o.idleExit.String())
	if o.once {
		if err := d.Pass(ctx); err != nil {
			return fmt.Errorf("daemon pass: %w", err)
		}
		return nil
	}
	err = d.Run(ctx, o.interval)
	if errors.Is(err, daemon.ErrIdle) {
		return nil // salida limpia: no se relanza (WSL)
	}
	if err == nil {
		log.InfoContext(ctx, "daemon stopped")
	}
	return err
}

// ensureDaemon arranca el daemon si no corre (forge daemon --ensure). Sin
// salida: lo llaman los ficheros de arranque del shell y VS Code.
func ensureDaemon(ctx context.Context) error {
	h, err := home.Default()
	if err != nil {
		return err
	}
	if err := h.Ensure(); err != nil {
		return err
	}
	env, err := service.DefaultEnv(h)
	if err != nil {
		return err
	}
	_, err = service.Ensure(ctx, env)
	return err
}

// refresh renueva el token con el issuer y el cliente guardados en el login.
func refresh(ctx context.Context, c credentials.Credentials) (auth.Token, error) {
	kc, err := auth.Discover(ctx, httpClient(), c.Issuer, c.ClientID)
	if err != nil {
		return auth.Token{}, err
	}
	return kc.Refresh(ctx, c.RefreshToken)
}
