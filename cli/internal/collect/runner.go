package collect

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"time"
	_ "time/tzdata" // Europe/Madrid también en equipos sin base de zonas (Windows)

	"github.com/hiberus-industria/forge/cli/internal/event"
)

// Policy son los umbrales de D104. Van en config.toml ([collectors]) y se
// revisan tras el primer mes de uso.
type Policy struct {
	// MalformedRatio: por encima de esta fracción de malformados en una
	// pasada con al menos MalformedMin registros, el formato no se reconoce.
	MalformedRatio float64
	MalformedMin   int
	// ActiveWithoutData: tiempo con actividad en la fuente y sin datos que
	// pausa el recolector.
	ActiveWithoutData time.Duration
	// FutureSkew: margen de un occurredAt en el futuro.
	FutureSkew time.Duration
	// PausedRetry: cada cuánto se reintenta un recolector en pausa (además de
	// al arrancar el daemon).
	PausedRetry time.Duration
}

// DefaultPolicy son los umbrales de D104.
func DefaultPolicy() Policy {
	return Policy{
		MalformedRatio:    0.20,
		MalformedMin:      20,
		ActiveWithoutData: 24 * time.Hour,
		FutureSkew:        time.Hour,
		PausedRetry:       time.Hour,
	}
}

// Sink recibe los eventos aceptados de una pasada dentro de la transacción
// que guarda el cursor: o se guardan las dos cosas o ninguna. El daemon filtra
// por canal (D58) y encola.
type Sink func(ctx context.Context, tx *sql.Tx, events []event.UsageEvent) error

// Outcome resume una pasada de un recolector.
type Outcome struct {
	Kind string
	// Ran es false si no se leyó la fuente (no instalado o en pausa sin
	// tocarle reintento).
	Ran       bool
	Status    string
	Reason    string
	Events    int
	Malformed int
	// Held: la pasada no guardó cursor (fuente activa sin datos, aún dentro
	// del plazo de D104).
	Held bool
}

// Runner es el ejecutor común de los recolectores: aplica la política de
// D104, guarda cursor y estado y entrega los eventos al Sink. Uno por proceso
// de daemon: los recolectores en pausa se reintentan en su primera pasada.
type Runner struct {
	db     *sql.DB
	env    Env
	policy Policy
	log    *slog.Logger
	now    func() time.Time
	// retried son los recolectores en pausa ya reintentados en este proceso.
	retried map[string]bool
}

// NewRunner crea el ejecutor.
func NewRunner(db *sql.DB, env Env, p Policy, log *slog.Logger) *Runner {
	return &Runner{db: db, env: env, policy: p, log: log, now: time.Now, retried: map[string]bool{}}
}

// SetClock cambia el reloj (tests).
func (r *Runner) SetClock(now func() time.Time) { r.now = now }

// Madrid es la zona del «día» de Forge (AGENTS.md § Convenciones).
var Madrid = func() *time.Location {
	l, err := time.LoadLocation("Europe/Madrid")
	if err != nil {
		panic(fmt.Sprintf("embedded tzdata without Europe/Madrid: %v", err))
	}
	return l
}()

// MonthStart es el inicio del mes en curso en Europe/Madrid: el suelo del
// primer backfill (D25).
func MonthStart(now time.Time) time.Time {
	l := now.In(Madrid)
	return time.Date(l.Year(), l.Month(), 1, 0, 0, 0, 0, Madrid)
}

// ParseSince lee la fecha de una relectura: AAAA-MM-DD (inicio del día en
// Europe/Madrid) o un instante RFC 3339.
func ParseSince(s string) (time.Time, error) {
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t, nil
	}
	t, err := time.ParseInLocation(time.DateOnly, s, Madrid)
	if err != nil {
		return time.Time{}, fmt.Errorf("invalid date %q (expected YYYY-MM-DD): %w", s, err)
	}
	return t, nil
}

// Run hace una pasada de un recolector. Un error devuelto es un fallo
// pasajero o de state.db: el cursor no se movió y se reintenta en la
// siguiente pasada. Las pausas de D104 no son error: van en el Outcome.
func (r *Runner) Run(ctx context.Context, c Collector, sink Sink) (Outcome, error) {
	now := r.now().UTC()
	kind := c.Kind()
	out := Outcome{Kind: kind}
	st, err := LoadState(ctx, r.db, kind, now)
	if err != nil {
		return out, err
	}

	det := c.Detect(r.env)
	st.Detected, st.HarnessVersion = det.Installed, det.Version
	if !det.Installed {
		out.Status = st.Status
		return out, SaveState(ctx, r.db, st)
	}
	if st.Paused() {
		if r.retried[kind] && now.Sub(st.LastAttemptAt) < r.policy.PausedRetry {
			out.Status, out.Reason = st.Status, st.Reason
			return out, SaveState(ctx, r.db, st)
		}
		st.LastAttemptAt = now
	}
	r.retried[kind] = true
	out.Ran = true

	cur, since, found, err := LoadCursor(ctx, r.db, kind)
	if err != nil {
		return out, err
	}
	if !found {
		since = MonthStart(now)
	}
	resyncs, err := pendingResyncs(ctx, r.db, kind)
	if err != nil {
		return out, err
	}
	if len(resyncs) > 0 {
		cur, since = Cursor{}, resyncs[0].Since
		for _, rs := range resyncs[1:] {
			if rs.Since.Before(since) {
				since = rs.Since
			}
		}
	}

	batch, next, err := c.Collect(ctx, r.env, cur.Clone(), since)
	if errors.Is(err, ErrFormat) {
		return r.pause(ctx, st, out, ReasonFormat, err.Error(), now)
	}
	if err != nil {
		return out, fmt.Errorf("collect %s: %w", kind, err)
	}

	events := r.check(&batch, now)
	malformed := batch.MalformedTotal()
	out.Events, out.Malformed = len(events), malformed
	if batch.Read >= r.policy.MalformedMin && float64(malformed) > r.policy.MalformedRatio*float64(batch.Read) {
		detail := fmt.Sprintf("%d of %d records malformed", malformed, batch.Read)
		return r.pause(ctx, st, out, ReasonMalformedRatio, detail, now)
	}

	if len(events)+malformed == 0 {
		ref := st.LastOutputAt
		if ref.IsZero() {
			ref = st.CreatedAt
		}
		if c.Activity(r.env, ref) {
			// Hay uso en la fuente y no sale nada: se retiene el cursor (un
			// parser roto que ignora las líneas no debe saltárselas) y, pasado
			// el plazo, se pausa (D104).
			if st.QuietSince.IsZero() {
				st.QuietSince = now
			}
			if now.Sub(st.QuietSince) >= r.policy.ActiveWithoutData {
				detail := "source active since " + st.QuietSince.Format(time.RFC3339) + " without usage records"
				return r.pause(ctx, st, out, ReasonActiveWithoutData, detail, now)
			}
			out.Held, out.Status, out.Reason = true, st.Status, st.Reason
			return out, SaveState(ctx, r.db, st)
		}
	} else {
		st.LastOutputAt = now
	}
	st.QuietSince = time.Time{}

	status := StatusOK
	if c.Tested().Classify(det.Version) == VersionNewer {
		status = StatusUntested
	}
	if status != st.Status {
		st.StatusSince = now
		if st.Paused() {
			r.log.InfoContext(ctx, "collector resumed", "collector", kind)
		}
	}
	st.Status, st.Reason, st.Detail = status, "", ""
	for reason, n := range batch.Malformed {
		st.Malformed[reason] += int64(n)
	}
	for i := range events {
		if events[i].OccurredAt.After(st.LastEventAt) {
			st.LastEventAt = events[i].OccurredAt.UTC()
		}
	}
	out.Status = status
	if err := r.commit(ctx, st, events, next, since, resyncs, sink, now); err != nil {
		return out, err
	}
	if cl, ok := c.(SourceCleaner); ok && malformed == 0 {
		r.clean(ctx, cl, kind, next, since, now)
	}
	return out, nil
}

// clean deja que el recolector limpie su fuente tras una pasada aceptada sin
// malformados y guarda el cursor resultante.
func (r *Runner) clean(ctx context.Context, cl SourceCleaner, kind string, cur Cursor, since, now time.Time) {
	next, changed, err := cl.AfterCommit(ctx, r.env, cur)
	if err != nil {
		r.log.WarnContext(ctx, "collector source cleanup failed", "collector", kind, "error", err)
	}
	if !changed {
		return
	}
	if err := SaveCursor(ctx, r.db, kind, next, since, now); err != nil {
		r.log.ErrorContext(ctx, "save cursor after source cleanup", "collector", kind, "error", err)
	}
}

// unassignedDevice ocupa el deviceId, obligatorio en el contrato, hasta que
// la cola pone el vigente al enviar (08 § Daemon).
const unassignedDevice = "00000000-0000-0000-0000-000000000000"

// check aplica las comprobaciones de sentido: lo que no pasa cuenta como
// malformado (D104).
func (r *Runner) check(b *Batch, now time.Time) []event.UsageEvent {
	ok := b.Events[:0]
	for i := range b.Events {
		e := b.Events[i]
		e.DeviceID = unassignedDevice
		if reason := Check(&e, now, r.policy.FutureSkew); reason != "" {
			b.AddMalformed(reason)
			continue
		}
		ok = append(ok, e)
	}
	// Defensa: la base del umbral no puede ser menor que lo contado.
	b.Read = max(b.Read, len(ok)+b.MalformedTotal())
	return ok
}

func (r *Runner) commit(ctx context.Context, st State, events []event.UsageEvent, next Cursor, since time.Time,
	resyncs []Resync, sink Sink, now time.Time,
) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin collector commit: %w", err)
	}
	err = func() error {
		if err := sink(ctx, tx, events); err != nil {
			return err
		}
		if err := SaveCursor(ctx, tx, st.Kind, next, since, now); err != nil {
			return err
		}
		if err := completeResyncs(ctx, tx, resyncs, now); err != nil {
			return err
		}
		return SaveState(ctx, tx, st)
	}()
	if err != nil {
		return errors.Join(err, tx.Rollback())
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit collector %s: %w", st.Kind, err)
	}
	return nil
}

// pause deja el recolector en pausa sin guardar cursor ni encolar (D104).
func (r *Runner) pause(ctx context.Context, st State, out Outcome, reason, detail string, now time.Time) (Outcome, error) {
	if !st.Paused() || st.Reason != reason {
		st.StatusSince = now
		r.log.WarnContext(ctx, "collector paused", "collector", st.Kind, "reason", reason, "detail", detail)
	}
	st.Status, st.Reason, st.Detail, st.LastAttemptAt = StatusPaused, reason, detail, now
	out.Status, out.Reason = StatusPaused, reason
	return out, SaveState(ctx, r.db, st)
}

// MalformedTotals copia los contadores para el heartbeat.
func (s State) MalformedTotals() map[string]int64 { return maps.Clone(s.Malformed) }
