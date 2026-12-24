package guard

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/logfile"
	"github.com/hiberus-industria/forge/cli/internal/service"
)

// lockWait es lo que insiste en tomar el bloqueo: quien mira si hay un guardián lo
// tiene un instante.
const lockWait = 500 * time.Millisecond

// Main es el proceso guardián: uno por centro. forge es el binario que lanza, y self,
// la orden con la que se arranca a sí mismo para dejar el sitio al nuevo.
func Main(ctx context.Context, version, forge string, self ...string) error {
	h, err := home.Default()
	if err != nil {
		return err
	}
	// Solo sus carpetas, sin home.Ensure: con el disco lleno dejaría vacío lo que reescribe.
	for dir, perm := range map[string]os.FileMode{h.State(): 0o700, h.Logs(): 0o755} {
		if err := os.MkdirAll(dir, perm); err != nil {
			return fmt.Errorf("create %s: %w", dir, err)
		}
	}
	lock, err := lockGuard(h)
	if errors.Is(err, service.ErrLocked) {
		return nil // ya hay uno
	}
	if err != nil {
		return err
	}
	defer func() { _ = lock.Unlock() }() // al renovarse ya está suelto: no pasa nada
	// Mientras esperaba el bloqueo, la instalación pudo dejar el puerto en manos de systemd.
	if e, err := service.DefaultEnv(h); err == nil && e.UsesSystemd() {
		return nil
	}

	w := logfile.New(h.Logs(), "supervisor")
	defer func() { _ = w.Close() }()
	log := slog.New(slog.NewTextHandler(w, nil))
	if _, err := os.Stat(forge); err != nil {
		log.Error("forge binary not found", "path", forge, "error", err)
		return fmt.Errorf("forge binary: %w", err)
	}

	ctx, stop := signal.NotifyContext(ctx, os.Interrupt, syscall.SIGTERM)
	defer stop()
	log.Info("guard started", "version", version, "revision", Revision, "forge", forge, "pid", os.Getpid())
	renew := run(ctx, options{home: h, forge: forge, log: log, port: func() (int, error) { return service.TelemetryPort(h) }})
	if !renew {
		log.Info("guard stopped")
		return nil
	}
	if err := lock.Unlock(); err != nil {
		log.Error("cannot release the guard lock", "error", err)
		return err
	}
	log.Info("leaving the port to the new guard", "command", self)
	if err := service.Spawn(self[0], self[1:]...); err != nil {
		log.Error("cannot start the new guard", "error", err)
		return err
	}
	return nil
}

func lockGuard(h home.Home) (*service.Lock, error) {
	for end := time.Now().Add(lockWait); ; time.Sleep(20 * time.Millisecond) {
		lock, err := service.TryLock(h.SupervisorLock())
		if !errors.Is(err, service.ErrLocked) || time.Now().After(end) {
			return lock, err
		}
	}
}
