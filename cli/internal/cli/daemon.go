package cli

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"runtime"
	"syscall"
	"time"

	"github.com/charmbracelet/x/term"
	"github.com/spf13/cobra"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/auth"
	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/fake"
	"github.com/hiberus-industria/forge/cli/internal/control"
	"github.com/hiberus-industria/forge/cli/internal/credentials"
	"github.com/hiberus-industria/forge/cli/internal/ctxcache"
	"github.com/hiberus-industria/forge/cli/internal/daemon"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/logfile"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
	"github.com/hiberus-industria/forge/cli/internal/telemetry"
	"github.com/hiberus-industria/forge/cli/internal/update"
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
			// La ruta del binario se fija al arrancar: tras forge update, en
			// ella está el nuevo (en Linux /proc/self/exe ya diría «deleted»).
			exe, err := service.Executable()
			if err != nil {
				return err
			}
			err = runDaemon(ctx, version, reg, daemonOpts{interval: interval, once: once, idleExit: idleExit, exe: exe})
			if errors.Is(err, errRestart) {
				return restartDaemon(exe)
			}
			return err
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
// encendida la máquina virtual. El guardián lo lanza con --idle-exit=0.
const wslIdleExit = 30 * time.Minute

// exitAlreadyRunning es el código de salida si otro daemon tiene el lock. No
// es 0 a propósito: systemd (Restart=on-failure) lo reintenta y toma el
// relevo cuando el otro termine; launchd relanza igual.
const exitAlreadyRunning = 3

type daemonOpts struct {
	interval time.Duration
	once     bool
	idleExit time.Duration
	exe      string
}

// errRestart: forge update instaló un binario nuevo, o forge login cambió de
// servidor, y pidió el reinicio (internal/control). runDaemon ya cerró todo; falta volver a arrancar.
var errRestart = errors.New("restart requested")

// restartDaemon vuelve con el binario nuevo. Con un guardián en marcha basta con salir:
// lo relanza él. Se mira ahora y no al arrancar: pudo lanzarlo otro, o morir el suyo.
func restartDaemon(exe string) error {
	h, err := home.Default()
	if err != nil {
		return err
	}
	env, err := service.DefaultEnv(h)
	if err != nil {
		return err
	}
	if guarded, err := service.GuardRunning(env); err == nil && guarded {
		return nil
	}
	return reexec(exe)
}

// signalPoll es cada cuánto mira el daemon las señales de update y uninstall.
const signalPoll = 2 * time.Second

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
	// Las señales que ya existían al arrancar no cuentan (internal/control).
	signals := control.NewWatcher(l.home)
	update.CleanOld(o.exe)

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
	tokens := &credentials.DaemonSource{Store: l.credentials(), Server: l.server, Refresh: refresh}
	client := api.New(l.server, tokens)
	contexts := ctxcache.New(l.home.State())
	d, err := daemon.New(daemon.Config{
		DB: db, API: client, Ingester: client, Version: version, Log: log,
		Collectors: reg, Translators: l.translators(db, log), Env: l.collectEnv(), Policy: l.cfg.Policy(), IdleExit: o.idleExit,
		Update: selfUpdater(l, version, log), Doctor: daemonDoctor(l, db, version),
		Contexts: &contexts, ContextAPI: client,
	})
	if err != nil {
		return err
	}
	if err := control.WriteDaemonInfo(l.home, control.DaemonInfo{PID: os.Getpid(), Version: version, Server: l.server, StartedAt: time.Now().UTC()}); err != nil {
		log.WarnContext(ctx, "cannot write daemon info", "error", err)
	}
	log.InfoContext(ctx, "daemon started", "version", version, "server", l.server, "home", l.home.Root(),
		"pid", os.Getpid(), "idle_exit", o.idleExit.String())
	if o.once {
		if err := d.Pass(ctx); err != nil {
			return fmt.Errorf("daemon pass: %w", err)
		}
		return nil
	}
	// forge update y forge login (reinicio) y forge uninstall (parada) avisan con una
	// señal: la pasada en curso termina y el daemon sale limpio.
	runCtx, cancelRun := context.WithCancel(ctx)
	defer cancelRun()
	var got control.Kind
	watched := make(chan struct{})
	go func() {
		defer close(watched)
		if k, ok := signals.Wait(runCtx.Done(), signalPoll); ok {
			got = k
			cancelRun()
		}
	}()
	err = d.Run(runCtx, o.interval)
	cancelRun()
	<-watched
	switch {
	case errors.Is(err, daemon.ErrIdle):
		return nil // salida limpia: no se relanza (WSL)
	case err != nil:
		return err
	case got == control.Restart:
		log.InfoContext(ctx, "restarting on request")
		return errRestart
	case got == control.Stop:
		log.InfoContext(ctx, "daemon stopped by forge uninstall")
		return nil
	}
	log.InfoContext(ctx, "daemon stopped")
	return nil
}

// selfUpdater es la auto-actualización del daemon (08 § Actualización). Sin
// ella en desarrollo (FORGE_HOME): el daemon de Aspire es un go run.
func selfUpdater(l local, version string, log *slog.Logger) func(context.Context) error {
	if os.Getenv(home.DevEnv) != "" {
		return nil
	}
	return func(ctx context.Context) error {
		u, err := update.New(l.server, l.home, version, runtime.GOOS, runtime.GOARCH)
		if err != nil {
			return err
		}
		res, err := u.Run(ctx)
		if err != nil {
			return err
		}
		log.InfoContext(ctx, "self-update done", "from", res.From, "to", res.To, "updated", res.Updated)
		if res.Updated {
			setInstalledVersion(res.To)
		}
		return nil
	}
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
