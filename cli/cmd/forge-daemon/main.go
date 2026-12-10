// Command forge-daemon es el supervisor del daemon en Windows (08 § Servicio
// sin administrador): lo arranca la clave Run del usuario al iniciar sesión,
// se compila sin consola (-H=windowsgui) y mantiene vivo «forge.exe daemon»,
// que está en la misma carpeta. Uno solo por centro (supervisor.lock).
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"

	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/logfile"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/supervisor"
)

// version la fija el build de release (-ldflags "-X main.version=…").
var version = "dev"

func main() {
	if err := run(); err != nil {
		// Sin consola: el error va al log si se pudo abrir; el código de
		// salida queda para quien lo lance a mano.
		os.Exit(1)
	}
}

func run() error {
	h, err := home.Default()
	if err != nil {
		return err
	}
	if err := h.Ensure(); err != nil {
		return err
	}
	w := logfile.New(h.Logs(), "supervisor")
	defer func() { _ = w.Close() }()
	log := slog.New(slog.NewTextHandler(w, nil))

	lock, err := service.TryLock(h.SupervisorLock())
	if errors.Is(err, service.ErrLocked) {
		return nil // ya hay uno
	}
	if err != nil {
		log.Error("cannot take supervisor lock", "error", err)
		return err
	}
	defer func() { _ = lock.Unlock() }()

	self, err := service.Executable()
	if err != nil {
		log.Error("cannot resolve own path", "error", err)
		return err
	}
	exe := filepath.Join(filepath.Dir(self), "forge")
	if runtime.GOOS == "windows" {
		exe += ".exe"
	}
	if _, err := os.Stat(exe); err != nil {
		log.Error("forge binary not found next to the supervisor", "path", exe, "error", err)
		return fmt.Errorf("forge binary: %w", err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	log.Info("supervisor started", "version", version, "daemon", exe)
	supervisor.Run(ctx, supervisor.DefaultPolicy(), supervisor.DaemonStart(exe), log)
	return nil
}
