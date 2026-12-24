// Package setup son los pasos de forge setup (08 § Comandos) sin interfaz:
// detectar harnesses, aplicar su configuración y seguir el backfill del mes
// que hace el daemon. El orden y la presentación los pone internal/tui.
//
// El backfill no lo hace setup: el daemon lee desde el día 1 del mes en su
// primera pasada (translate.MonthStart) y solo él escribe cursores. Setup mira
// state.db hasta que hay una pasada posterior al arranque y la cola está
// vacía.
package setup

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

// Harness es un harness tal como lo ve setup.
type Harness struct {
	Kind, Name, Version string
	// Installed: el recolector encuentra su fuente.
	Installed bool
	// Targets es la configuración que Forge cambiaría (collect.Configurer).
	Targets []string
}

// Detect recorre los recolectores: los detectados y los que tienen algo que
// configurar (VS Code no tiene fuente hasta que se configura).
func Detect(reg collect.Registry, env collect.Env) []Harness {
	var out []Harness
	for _, c := range reg {
		det := c.Detect(env)
		h := Harness{Kind: c.Kind(), Name: harnesscfg.DisplayName(c.Kind()), Version: det.Version, Installed: det.Installed}
		if cf, ok := c.(collect.Configurer); ok {
			h.Targets = cf.Targets(env)
		}
		if h.Installed || len(h.Targets) > 0 {
			out = append(out, h)
		}
	}
	return out
}

// Targets junta lo que se configuraría de todos los harnesses.
func Targets(hs []Harness) []string {
	var out []string
	for _, h := range hs {
		out = append(out, h.Targets...)
	}
	return out
}

// Configure aplica la configuración de todos los harnesses que la tienen;
// sigue aunque uno falle.
func Configure(reg collect.Registry, env collect.Env) ([]string, error) {
	var changed []string
	var errs []error
	for _, c := range reg {
		cf, ok := c.(collect.Configurer)
		if !ok {
			continue
		}
		ch, err := cf.Configure(env)
		changed = append(changed, ch...)
		if err != nil {
			errs = append(errs, fmt.Errorf("configure %s: %w", harnesscfg.DisplayName(c.Kind()), err))
		}
	}
	return changed, errors.Join(errs...)
}

// Progress es el avance del backfill.
type Progress struct {
	// Passed: el daemon ha completado una pasada desde el arranque de setup.
	Passed bool
	// Pending son los usos en cola sin enviar.
	Pending int64
	// Sent es lo enviado desde el arranque de setup, por herramienta.
	Sent []queue.SentTotal
	// Blocked: el envío está parado (sesión caducada, dispositivo revocado, cuenta sin acceso).
	Blocked *queue.Blocked
}

// Done dice si el backfill ha terminado: una pasada completa y la cola vacía.
func (p Progress) Done() bool { return p.Passed && p.Pending == 0 }

// SentEvents es el total de usos enviados.
func (p Progress) SentEvents() int64 {
	var n int64
	for _, t := range p.Sent {
		n += t.Events
	}
	return n
}

// Fraction es la parte enviada de lo leído hasta ahora (0–1).
func (p Progress) Fraction() float64 {
	sent := p.SentEvents()
	if sent+p.Pending == 0 {
		if p.Passed {
			return 1
		}
		return 0
	}
	return float64(sent) / float64(sent+p.Pending)
}

// Watcher lee el avance del backfill desde state.db.
type Watcher struct {
	db       *sql.DB
	start    time.Time
	baseline map[string]queue.SentTotal
	// LastPassKey es el ajuste con la hora de la última pasada del daemon.
	lastPassKey string
}

// NewWatcher toma la foto de lo ya enviado: el resumen cuenta solo lo nuevo.
func NewWatcher(ctx context.Context, db *sql.DB, lastPassKey string, start time.Time) (*Watcher, error) {
	totals, err := queue.SentTotals(ctx, db)
	if err != nil {
		return nil, err
	}
	w := &Watcher{db: db, start: start, baseline: map[string]queue.SentTotal{}, lastPassKey: lastPassKey}
	for _, t := range totals {
		w.baseline[t.ToolKind] = t
	}
	return w, nil
}

// Progress lee el avance.
func (w *Watcher) Progress(ctx context.Context) (Progress, error) {
	var p Progress
	last, err := statedb.Get(ctx, w.db, w.lastPassKey)
	switch {
	case errors.Is(err, statedb.ErrNotFound):
	case err != nil:
		return p, err
	default:
		// La hora se guarda en segundos: una pasada en el mismo segundo que
		// el arranque cuenta.
		if t, perr := time.Parse(time.RFC3339, last); perr == nil && !t.Before(w.start.Truncate(time.Second)) {
			p.Passed = true
		}
	}
	stats, err := queue.New(w.db).Stats(ctx)
	if err != nil {
		return p, err
	}
	p.Pending = stats.Pending
	totals, err := queue.SentTotals(ctx, w.db)
	if err != nil {
		return p, err
	}
	for _, t := range totals {
		b := w.baseline[t.ToolKind]
		d := queue.SentTotal{ToolKind: t.ToolKind, Events: t.Events - b.Events, CostUSD: t.CostUSD - b.CostUSD, Credits: t.Credits - b.Credits}
		if d.Events > 0 {
			p.Sent = append(p.Sent, d)
		}
	}
	if p.Blocked, err = queue.ReadBlocked(ctx, w.db); err != nil {
		return p, err
	}
	return p, nil
}
