// Package supervisor mantiene vivo el daemon en Windows (08 § Servicio sin
// administrador): lanza «forge.exe daemon» oculto y lo relanza cuando
// termina, con espera exponencial de 1 s a 5 min. Si el daemon llevaba un
// rato sano, la espera vuelve al mínimo: matarlo lo trae de vuelta en 1 s.
package supervisor

import (
	"context"
	"log/slog"
	"time"
)

// Policy son las esperas entre relanzamientos.
type Policy struct {
	Min, Max time.Duration
	// Healthy: si el daemon duró al menos esto, la espera vuelve a Min.
	Healthy time.Duration
}

// DefaultPolicy es la de 08-cli: 1 s → 5 min.
func DefaultPolicy() Policy {
	return Policy{Min: time.Second, Max: 5 * time.Minute, Healthy: time.Minute}
}

// Start lanza el daemon y devuelve una función que espera a que termine.
type Start func(ctx context.Context) (wait func() error, err error)

// Run relanza el daemon hasta que se cancela ctx (fin de sesión). Al
// cancelar, Start debe matar el proceso (exec.CommandContext lo hace).
func Run(ctx context.Context, p Policy, start Start, log *slog.Logger) {
	delay := p.Min
	for ctx.Err() == nil {
		began := time.Now()
		wait, err := start(ctx)
		if err == nil {
			err = wait()
		}
		if ctx.Err() != nil {
			return
		}
		ran := time.Since(began)
		if ran >= p.Healthy {
			delay = p.Min
		}
		log.WarnContext(ctx, "daemon exited, restarting", "error", err, "ran", ran.Round(time.Second).String(), "retry_in", delay.String())
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
		delay = min(delay*2, p.Max)
	}
}
