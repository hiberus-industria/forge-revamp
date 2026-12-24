package service

import (
	"context"
	"errors"
	"fmt"
	"os"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// ErrRelay dice que el servicio ya tiene otro daemon listo, el de quien lo mantiene en
// marcha, y que este tiene que salir para dejarle el sitio.
var ErrRelay = errors.New("another daemon is ready to take over")

// Sync deja el servicio al día y comprueba que el puerto atiende. Es Install para el propio
// daemon, que lo llama tras actualizarse (08 § Actualización, paso 7): no se para ni se
// reinicia a sí mismo, que es lo que haría Install a mitad del trabajo.
func Sync(ctx context.Context, e Env) error {
	guarded, err := e.syncWithGuard(ctx)
	if err != nil || guarded {
		return err
	}
	rerr := InstallReceiver(ctx, e)
	if errors.Is(rerr, ErrNoSystemd) {
		return &ReceiverError{Err: rerr}
	}
	// También sin puerto: el daemon tiene que volver tras reiniciar el equipo.
	if err := e.syncDaemon(ctx); err != nil {
		return err
	}
	if rerr != nil {
		return &ReceiverError{Err: rerr}
	}
	return nil
}

// guardStart es lo que se espera a que un guardián recién lanzado tome su bloqueo. Los tests
// lo acortan.
var guardStart = 10 * time.Second

// syncWithGuard es Sync donde el puerto lo tiene el guardián. Uno en marcha se queda,
// aunque la distro tenga ya systemd: cambiarlo para también a este daemon, y lo hace
// Install. guarded = es de esos equipos.
func (e Env) syncWithGuard(ctx context.Context) (guarded bool, err error) {
	if !e.hasGuard() {
		return false, nil
	}
	running, err := GuardRunning(e)
	if err != nil {
		return true, err
	}
	if !running && e.canHoldPort(ctx) == nil {
		return false, nil
	}
	if e.Platform == WSL {
		err = installProfiles(e)
	} else {
		err = setRunKey(runValue(e))
	}
	if err != nil {
		return true, err
	}
	if err := prepareGuard(ctx, e); err != nil {
		return true, &ReceiverError{Err: err}
	}
	if running {
		if err := waitGuard(ctx, e); err != nil {
			return true, &ReceiverError{Err: err}
		}
		return true, nil
	}
	if _, err := Ensure(ctx, e); err != nil {
		return true, &ReceiverError{Err: err}
	}
	// Sin guardián a la vista este daemon sigue: si sale, no lo relanza nadie.
	wctx, cancel := context.WithTimeout(ctx, guardStart)
	defer cancel()
	if !waitUntil(wctx, func() (bool, error) { return GuardRunning(e) }) {
		return true, &ReceiverError{Err: errors.New("el guardián del puerto no arranca; mira por qué en ~/forge/logs")}
	}
	return true, ErrRelay
}

// syncDaemon deja al día el servicio del daemon con launchd o systemd. Si no estaba
// cargado, lo arranca, y da ErrRelay: falla mientras este daemon siga, y lo reintentan.
func (e Env) syncDaemon(ctx context.Context) error {
	if e.Platform == MacOS {
		if _, err := writeIfChanged(e.plistPath(), plist(e)); err != nil {
			return err
		}
		// launchd lee el fichero nuevo al iniciar sesión.
		if e.Run(ctx, "launchctl", "print", e.launchdTarget()+"/"+launchdLabel) == nil {
			return nil
		}
		if err := bootstrapLaunchd(ctx, e, e.plistPath()); err != nil {
			return fmt.Errorf("load LaunchAgent: %w", err)
		}
		return ErrRelay
	}
	if e.Platform == WSL {
		if err := installProfiles(e); err != nil {
			return err
		}
	}
	changed, err := writeIfChanged(e.unitPath(), unit(e))
	if err != nil {
		return err
	}
	systemctl := func(args ...string) error {
		return e.Run(ctx, "systemctl", append([]string{"--user"}, args...)...)
	}
	if changed {
		err = systemctl("daemon-reload")
	}
	if err == nil && systemctl("is-enabled", "--quiet", unitName) != nil {
		err = systemctl("enable", unitName)
	}
	if err != nil {
		return fmt.Errorf("update systemd user service: %w", err)
	}
	if systemctl("is-active", "--quiet", unitName) == nil {
		return nil
	}
	if err := systemctl("start", unitName); err != nil {
		return fmt.Errorf("start systemd user service: %w", err)
	}
	return ErrRelay
}

func writeIfChanged(path, text string) (changed bool, err error) {
	if b, err := os.ReadFile(path); err == nil && string(b) == text {
		return false, nil
	}
	return true, textfile.WriteAtomic(path, []byte(text), 0o644)
}
