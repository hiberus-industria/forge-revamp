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
	"time"

	"github.com/hiberus-industria/forge/cli/internal/control"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/logfile"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/supervisor"
	"github.com/hiberus-industria/forge/cli/internal/update"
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
	defer func() { _ = lock.Unlock() }() // ya suelto tras un reinicio: no pasa nada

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

	update.CleanOld(exe)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	log.Info("supervisor started", "version", version, "daemon", exe)

	// forge update y forge uninstall avisan con una señal (internal/control):
	// el daemon sale por su cuenta y el supervisor deja de relanzarlo. Si el
	// daemon no sale en signalGrace, se le mata.
	sig := control.NewWatcher(h)
	runCtx, cancelRun := context.WithCancel(ctx)
	defer cancelRun()
	go func() {
		k, ok := sig.Wait(runCtx.Done(), signalPoll)
		if !ok {
			return
		}
		log.Info("signal received", "signal", string(k))
		select {
		case <-time.After(signalGrace):
			log.Warn("daemon did not stop in time, killing it")
			cancelRun()
		case <-runCtx.Done():
		}
	}()
	signalled := func() bool { _, ok := sig.Check(); return ok }
	supervisor.Run(runCtx, supervisor.DefaultPolicy(), supervisor.DaemonStart(exe), log, signalled)
	cancelRun()

	if k, ok := sig.Check(); ok && k == control.Restart && ctx.Err() == nil {
		// forge update ya puso el supervisor nuevo en esta ruta: se suelta el
		// lock y se arranca para que lance el daemon nuevo.
		if err := lock.Unlock(); err != nil {
			log.Error("cannot release supervisor lock", "error", err)
			return err
		}
		log.Info("restarting with the updated supervisor", "path", self)
		if err := service.Spawn(self); err != nil {
			log.Error("cannot start the updated supervisor", "error", err)
			return err
		}
		return nil
	}
	log.Info("supervisor stopped")
	return nil
}

// Comprobación de las señales y espera máxima a que el daemon salga.
const (
	signalPoll  = 2 * time.Second
	signalGrace = 30 * time.Second
)
