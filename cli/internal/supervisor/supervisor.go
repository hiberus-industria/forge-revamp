// Package supervisor mantiene vivos los procesos que lanza el guardián (12 § El
// puerto no se cierra nunca): los relanza si terminan, con una espera que crece si
// fallan seguido, y al recibir una señal les da un plazo para salir por su cuenta.
//
// Forma parte del guardián: un cambio aquí puede exigir subir guard.Revision.
package supervisor

import (
	"context"
	"log/slog"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/control"
	"github.com/hiberus-industria/forge/cli/internal/home"
)

// Policy son las esperas entre relanzamientos.
type Policy struct {
	// Healthy: uno que duró al menos esto no estaba fallando.
	Healthy time.Duration
	// Again es la espera tras uno sano.
	Again time.Duration
	// Min y Max: la espera tras uno que falla empieza en Min y se dobla hasta Max.
	Min, Max time.Duration
}

// Process es un proceso en marcha.
type Process struct {
	// Wait espera a que termine.
	Wait func() error
	// Stop le pide que salga; Kill lo mata.
	Stop, Kill func()
}

// Child es un proceso que hay que mantener en marcha.
type Child struct {
	Name   string
	Policy Policy
	// Start lanza el proceso.
	Start func() (Process, error)
	// Busy, si no es nil, dice que ya hay otro en marcha que no es de este guardián:
	// se espera a que termine.
	Busy func() bool
}

var (
	// signalPoll es cada cuánto se miran las señales de update y uninstall.
	signalPoll = 2 * time.Second
	// signalGrace es el plazo para salir tras una señal; después se mata.
	signalGrace = 30 * time.Second
	// busyPoll es cada cuánto se mira si terminó el que no es de este guardián.
	busyPoll = 5 * time.Second
)

// Keep mantiene c en marcha hasta que se cancela ctx o llega la señal de parada, y
// vuelve cuando el proceso ha terminado. Con la de reinicio sale él solo, y se
// relanza al momento: en su ruta ya está el binario nuevo.
func Keep(ctx context.Context, h home.Home, c Child, log *slog.Logger) {
	log = log.With("process", c.Name)
	delay := c.Policy.Min
	for {
		for c.Busy != nil && c.Busy() {
			if !sleep(ctx, busyPoll) {
				return
			}
		}
		// Uno por arranque: el proceso que se lanza ahora tampoco ve las señales de antes.
		signals := control.NewWatcher(h)
		if ctx.Err() != nil {
			return
		}
		began := time.Now()
		err := c.run(ctx, signals, log)
		ran := time.Since(began)

		wait, next := delay, min(delay*2, c.Policy.Max)
		if ran >= c.Policy.Healthy {
			wait, next = c.Policy.Again, c.Policy.Min
		}
		log.WarnContext(ctx, "process exited", "error", err, "ran", ran.Round(time.Millisecond).String())
		wctx, cancel := context.WithTimeout(ctx, wait)
		got, _ := signals.Wait(wctx.Done(), signalPoll) // con la de reinicio no espera más
		cancel()
		if got == control.Stop {
			return
		}
		delay = next
	}
}

// run lanza el proceso y espera a que termine.
func (c Child) run(ctx context.Context, signals *control.Watcher, log *slog.Logger) error {
	p, err := c.Start()
	if err != nil {
		return err
	}
	exited := make(chan error, 1)
	go func() { exited <- p.Wait() }()
	poll := time.NewTicker(signalPoll)
	defer poll.Stop()
	stop := ctx.Done()
	var late <-chan time.Time
	for {
		select {
		case err := <-exited:
			return err
		case <-stop:
			p.Stop()
			stop, late = nil, time.After(signalGrace)
		case <-poll.C:
			// El proceso ve la misma señal y sale solo.
			if _, ok := signals.Check(); ok && late == nil {
				late = time.After(signalGrace)
			}
		case <-late:
			log.WarnContext(ctx, "process did not stop in time, killing it")
			p.Kill()
		}
	}
}

// sleep espera d; false si se cancela ctx.
func sleep(ctx context.Context, d time.Duration) bool {
	select {
	case <-ctx.Done():
		return false
	case <-time.After(d):
		return true
	}
}
