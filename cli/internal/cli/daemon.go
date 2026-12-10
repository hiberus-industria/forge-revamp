package cli

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/spf13/cobra"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/auth"
	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/fake"
	"github.com/hiberus-industria/forge/cli/internal/credentials"
	"github.com/hiberus-industria/forge/cli/internal/daemon"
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
	)
	cmd := &cobra.Command{
		Use:   "daemon",
		Short: "Proceso de fondo: lee, encola y envía el uso (lo lanza el servicio)",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			ctx, stop := signal.NotifyContext(cmd.Context(), os.Interrupt, syscall.SIGTERM)
			defer stop()
			reg := collectors()
			if fakeProvider != "" {
				g := fake.NewGenerator(fakeProvider, fakeCount)
				g.Tool = fakeTool
				reg = append(reg, g)
			}
			return runDaemon(ctx, version, reg, interval, once)
		},
	}
	cmd.Flags().DurationVar(&interval, "interval", time.Minute, "tiempo entre pasadas")
	cmd.Flags().BoolVar(&once, "once", false, "una sola pasada y salir")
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

func runDaemon(ctx context.Context, version string, reg collect.Registry, interval time.Duration, once bool) (err error) {
	l, err := openLocal()
	if err != nil {
		return err
	}
	log, shutdown, err := telemetry.Setup(ctx, version, os.Stderr, slog.LevelInfo)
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
		Collectors: reg, Env: l.collectEnv(), Policy: l.cfg.Policy(),
	})
	if err != nil {
		return err
	}
	log.InfoContext(ctx, "daemon started", "server", l.server, "home", l.home.Root())
	if once {
		if err := d.Pass(ctx); err != nil {
			return fmt.Errorf("daemon pass: %w", err)
		}
		return nil
	}
	return d.Run(ctx, interval)
}

// refresh renueva el token con el issuer y el cliente guardados en el login.
func refresh(ctx context.Context, c credentials.Credentials) (auth.Token, error) {
	kc, err := auth.Discover(ctx, httpClient(), c.Issuer, c.ClientID)
	if err != nil {
		return auth.Token{}, err
	}
	return kc.Refresh(ctx, c.RefreshToken)
}
