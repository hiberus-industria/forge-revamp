package service

import (
	"context"
	"errors"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/control"
	"github.com/hiberus-industria/forge/cli/internal/receiver"
)

// hasGuard dice si en esta plataforma puede hacer falta el guardián.
func (e Env) hasGuard() bool { return e.Platform == Windows || e.Platform == WSL }

// usesGuard dice si el puerto lo tiene el guardián: siempre en Windows y, en WSL,
// salvo que Forge esté instalado con systemd. Solo mira ficheros: se pregunta en cada
// comando.
func (e Env) usesGuard() bool { return e.hasGuard() && !e.UsesSystemd() }

// UsesSystemd dice si es una distro de WSL donde el puerto lo guarda systemd: ahí un
// guardián sobra.
func (e Env) UsesSystemd() bool {
	return e.Platform == WSL && e.SystemdBooted() && fileExists(e.unitPath())
}

// LacksSystemd dice si es una distro de WSL que no arrancó con systemd: ahí se puede
// activar, y Forge arrancaría con la distro.
func (e Env) LacksSystemd() bool { return e.Platform == WSL && !e.SystemdBooted() }

// GuardRunning dice si hay un guardián en este centro.
func GuardRunning(e Env) (bool, error) {
	if !fileExists(e.Forge.SupervisorLock()) { // mirarlo lo crearía
		return false, nil
	}
	return Held(e.Forge.SupervisorLock())
}

// prepareGuard elige el puerto antes de arrancar el guardián, que lo lee de config.toml.
func prepareGuard(ctx context.Context, e Env) error {
	_, err := e.choosePort(ctx)
	return err
}

// checkGuard comprueba que el puerto atiende con el guardián ya en marcha. Si está
// cerrado, cambia de guardián: solo mira qué puerto dice config.toml mientras no
// consigue abrir uno, y pudo cambiar después.
func checkGuard(ctx context.Context, e Env) error {
	err := waitGuard(ctx, e)
	if !errors.Is(err, receiver.ErrClosed) {
		return err
	}
	lock, err := stopGuard(ctx, e)
	if err != nil {
		return err
	}
	if err := lock.Unlock(); err != nil {
		return err
	}
	if _, err := Ensure(ctx, e); err != nil {
		return err
	}
	return waitGuard(ctx, e)
}

// waitGuard espera a que el puerto atienda.
func waitGuard(ctx context.Context, e Env) error {
	port, err := e.telemetryPort()
	if err != nil {
		return err
	}
	id, err := e.Forge.EnsureID()
	if err != nil {
		return err
	}
	return explain(e.waitReceiver(ctx, port, id), port)
}

// guardStop es lo que se espera a que salga el guardián, que da 30 s al daemon.
var guardStop = 40 * time.Second

var errGuardStuck = errors.New("el guardián de Forge no se para, y tiene el puerto de telemetría; reinicia el equipo (en WSL basta con wsl --shutdown) y ejecuta forge setup otra vez")

// stopGuard para el guardián, si lo hay, y se queda con su bloqueo. Hasta que se suelta,
// ningún comando forge lanza otro: cree que sigue ahí.
func stopGuard(ctx context.Context, e Env) (*Lock, error) {
	ctx, cancel := context.WithTimeout(ctx, guardStop)
	defer cancel()
	signalled := false
	for try := 0; ; try++ {
		lock, err := TryLock(e.Forge.SupervisorLock())
		if err == nil {
			if signalled && !e.waitFree(ctx) { // el guardián salió: faltan los que lanzó
				return nil, errors.Join(errGuardStuck, lock.Unlock())
			}
			return lock, nil
		}
		if !errors.Is(err, ErrLocked) {
			return nil, err
		}
		// Quien solo mira si hay guardián tiene el bloqueo un instante: al primer intento no
		// se para nada. Y se repite, por si otro comando lanzó uno después de la señal.
		if try%10 == 1 {
			if err := control.Send(e.Forge, control.Stop); err != nil {
				return nil, err
			}
			signalled = true
		}
		select {
		case <-ctx.Done():
			return nil, errGuardStuck
		case <-time.After(100 * time.Millisecond):
		}
	}
}

// waitFree espera a que terminen el daemon y el receptor.
func (e Env) waitFree(ctx context.Context) bool {
	return waitUntil(ctx, func() (bool, error) {
		daemon, err := Held(e.Forge.DaemonLock())
		if err != nil || daemon {
			return false, err
		}
		held, err := Held(e.Forge.ReceiverLock())
		return !held, err
	})
}

// WaitStopped espera hasta timeout a que no quede ningún proceso de Forge.
func WaitStopped(ctx context.Context, e Env, timeout time.Duration) bool {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	return waitUntil(ctx, func() (bool, error) { return Stopped(e) })
}

func waitUntil(ctx context.Context, cond func() (bool, error)) bool {
	for {
		if ok, err := cond(); err == nil && ok {
			return true
		}
		select {
		case <-ctx.Done():
			return false
		case <-time.After(200 * time.Millisecond):
		}
	}
}

// ours dice si en port contesta ya el Forge de este centro. Con un guardián en marcha,
// uno que no contesta puede ser el suyo, con el receptor aún arrancando: se le espera.
func (e Env) ours(ctx context.Context, port int) bool {
	id, err := e.Forge.EnsureID()
	if err != nil {
		return false
	}
	err = e.Probe(ctx, port, id)
	if errors.Is(err, receiver.ErrSilent) {
		if guarded, gerr := GuardRunning(e); gerr == nil && guarded {
			err = e.waitReceiver(ctx, port, id)
		}
	}
	return err == nil || errors.Is(err, receiver.ErrNotWritable)
}
