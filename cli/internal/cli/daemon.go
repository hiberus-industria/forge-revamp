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
	"github.com/hiberus-industria/forge/cli/internal/collect/fake"
	"github.com/hiberus-industria/forge/cli/internal/daemon"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
	"github.com/hiberus-industria/forge/cli/internal/telemetry"
)

// errNoToken indica que no hay credenciales: hasta P1.3b2 (forge login) el token llega por entorno.
var errNoToken = errors.New("no credentials: run forge login")

func newDaemonCmd(version string) *cobra.Command {
	var (
		interval     time.Duration
		fakeProvider string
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
			var sources []daemon.Source
			if fakeProvider != "" {
				sources = append(sources, fake.New(fakeProvider, fakeCount))
			}
			return runDaemon(ctx, version, sources, interval, once)
		},
	}
	cmd.Flags().DurationVar(&interval, "interval", time.Minute, "tiempo entre pasadas")
	cmd.Flags().BoolVar(&once, "once", false, "una sola pasada y salir")
	// Solo para desarrollo y pruebas (P1.3b1): consumos sintéticos.
	cmd.Flags().StringVar(&fakeProvider, "fake-collector", "", "genera consumos falsos de este proveedor")
	cmd.Flags().IntVar(&fakeCount, "fake-count", 1, "consumos falsos por pasada")
	_ = cmd.Flags().MarkHidden("interval")
	_ = cmd.Flags().MarkHidden("fake-collector")
	_ = cmd.Flags().MarkHidden("fake-count")
	return cmd
}

func runDaemon(ctx context.Context, version string, sources []daemon.Source, interval time.Duration, once bool) (err error) {
	h, err := home.Default()
	if err != nil {
		return err
	}
	if err := h.Ensure(); err != nil {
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

	db, err := statedb.Open(ctx, h.StateDB())
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, db.Close()) }()

	// Hasta P1.3b2 (credenciales y refresco) el token llega por entorno.
	token := os.Getenv("FORGE_ACCESS_TOKEN")
	if token == "" {
		return errNoToken
	}
	client := api.New(serverURL(), api.StaticToken(token))
	d, err := daemon.New(daemon.Config{
		DB: db, API: client, Ingester: client, Sources: sources, Version: version, Log: log,
	})
	if err != nil {
		return err
	}
	log.InfoContext(ctx, "daemon started", "server", serverURL(), "home", h.Root())
	if once {
		if err := d.Pass(ctx); err != nil {
			return fmt.Errorf("daemon pass: %w", err)
		}
		return nil
	}
	return d.Run(ctx, interval)
}
