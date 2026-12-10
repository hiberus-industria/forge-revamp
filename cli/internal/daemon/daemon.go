// Package daemon es el bucle de fondo del CLI (08 § Daemon): en cada pasada
// lee las fuentes, filtra por canal, encola, envía y manda el heartbeat.
//
// En P1.3b1 las fuentes son simples (Source); el ejecutor con la política de
// pausa de D104 y los cursores llegan en P1.4a.
package daemon

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/metric"
	"go.opentelemetry.io/otel/trace"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/channels"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
	"github.com/hiberus-industria/forge/cli/internal/telemetry"
)

// Ajustes del daemon en settings.
const (
	// DeviceIDKey es el deviceId registrado (lo escribe forge login).
	DeviceIDKey = "device_id"
	// LastPassKey es la hora (RFC 3339) de la última pasada completa.
	LastPassKey = "daemon_last_pass_at"
	// LastSentKey es la hora de la última pasada que envió algún lote.
	LastSentKey = "daemon_last_sent_at"
)

// ErrNotRegistered indica que el equipo aún no tiene dispositivo: no se lee nada.
var ErrNotRegistered = errors.New("device is not registered: run forge login")

// channelsMaxAge es cada cuánto se pide de nuevo la lista de canales.
const channelsMaxAge = 15 * time.Minute

// Source es una fuente de consumos.
type Source interface {
	Kind() string
	Collect(ctx context.Context, deviceID string) ([]event.UsageEvent, error)
}

// API es lo que el daemon usa del servidor, además del envío.
type API interface {
	channels.Lister
	SendHeartbeat(ctx context.Context, hb api.Heartbeat) (api.HeartbeatReply, error)
}

// Daemon reúne las piezas de una pasada.
type Daemon struct {
	db       *sql.DB
	queue    *queue.Queue
	sender   *queue.Sender
	channels *channels.Store
	api      API
	sources  []Source
	version  string
	log      *slog.Logger
	tracer   trace.Tracer
	m        metrics
	now      func() time.Time
}

// Config son las dependencias del daemon.
type Config struct {
	DB       *sql.DB
	API      API
	Ingester queue.Ingester
	Sources  []Source
	Version  string
	Log      *slog.Logger
}

// New crea un daemon.
func New(c Config) (*Daemon, error) {
	q := queue.New(c.DB)
	m, err := newMetrics()
	if err != nil {
		return nil, err
	}
	return &Daemon{
		db:       c.DB,
		queue:    q,
		sender:   queue.NewSender(c.DB, q, c.Ingester),
		channels: channels.NewStore(c.DB),
		api:      c.API,
		sources:  c.Sources,
		version:  c.Version,
		log:      c.Log,
		tracer:   otel.Tracer(telemetry.Scope),
		m:        m,
		now:      time.Now,
	}, nil
}

// Run hace una pasada al arrancar y otra cada interval hasta que se cancela ctx.
func (d *Daemon) Run(ctx context.Context, interval time.Duration) error {
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		if err := d.Pass(ctx); err != nil && !errors.Is(err, context.Canceled) {
			d.log.WarnContext(ctx, "daemon pass failed", "error", err)
		}
		select {
		case <-ctx.Done():
			return nil
		case <-t.C:
		}
	}
}

// Pass es una pasada completa. Los fallos de envío y de heartbeat se registran
// pero no la paran: la cola los reintenta en la siguiente.
func (d *Daemon) Pass(ctx context.Context) (err error) {
	ctx, span := d.tracer.Start(ctx, "forge.daemon.pass")
	defer func() { endSpan(span, err) }()

	deviceID, err := statedb.Get(ctx, d.db, DeviceIDKey)
	if errors.Is(err, statedb.ErrNotFound) {
		return ErrNotRegistered
	}
	if err != nil {
		return err
	}

	if err := d.collect(ctx, deviceID); err != nil {
		return err
	}
	d.flush(ctx)
	// Con el envío bloqueado (sesión caducada, dispositivo revocado) el
	// heartbeat también fallaría: se espera al próximo forge login.
	if b, err := d.sender.Blocked(ctx); err != nil {
		return err
	} else if b == nil {
		d.heartbeat(ctx, deviceID)
	}
	if s, err := d.queue.Stats(ctx); err == nil {
		d.m.queueSize.Record(ctx, s.Pending)
	}
	return d.mark(ctx, LastPassKey)
}

// mark guarda la hora de un hito para forge status.
func (d *Daemon) mark(ctx context.Context, key string) error {
	return statedb.Set(ctx, d.db, key, d.now().UTC().Format(time.RFC3339))
}

// collect lee las fuentes y encola lo que paga Hiberus. Sin lista de canales
// no lee nada: así nada se descarta por error (08 § Daemon, D58).
func (d *Daemon) collect(ctx context.Context, deviceID string) error {
	filter, err := d.channels.Refresh(ctx, d.api, channelsMaxAge)
	if errors.Is(err, channels.ErrNoList) {
		d.log.InfoContext(ctx, "no channel list yet: collection deferred", "error", err)
		return nil
	}
	if err != nil {
		return err
	}
	for _, src := range d.sources {
		if err := d.collectOne(ctx, src, deviceID, filter); err != nil {
			// Una fuente rota no para a las demás (la pausa de D104 llega en P1.4a).
			d.log.WarnContext(ctx, "collector failed", "collector", src.Kind(), "error", err)
		}
	}
	return nil
}

func (d *Daemon) collectOne(ctx context.Context, src Source, deviceID string, filter channels.Filter) (err error) {
	attrs := metric.WithAttributes(attribute.String("forge.collector", src.Kind()))
	ctx, span := d.tracer.Start(ctx, "forge.collector.collect", trace.WithAttributes(attribute.String("forge.collector", src.Kind())))
	defer func() { endSpan(span, err) }()

	events, err := src.Collect(ctx, deviceID)
	if err != nil {
		return fmt.Errorf("collect %s: %w", src.Kind(), err)
	}
	d.m.read.Add(ctx, int64(len(events)), attrs)
	keep, discarded := filter.Split(events)
	n, err := d.queue.Enqueue(ctx, keep)
	if err != nil {
		return err
	}
	d.m.enqueued.Add(ctx, int64(n), attrs)
	var total int64
	for _, c := range discarded {
		total += c
	}
	d.m.discarded.Add(ctx, total, attrs)
	return d.channels.AddDiscarded(ctx, discarded)
}

func (d *Daemon) flush(ctx context.Context) {
	ctx, span := d.tracer.Start(ctx, "forge.queue.flush")
	res, err := d.sender.Flush(ctx)
	d.m.sent.Add(ctx, int64(res.Accepted+res.Duplicated+res.Superseded))
	d.m.rejected.Add(ctx, int64(res.Rejected))
	span.SetAttributes(attribute.Int("forge.batches", res.Batches))
	if res.Batches > 0 {
		if err := d.mark(ctx, LastSentKey); err != nil {
			d.log.WarnContext(ctx, "cannot record last send", "error", err)
		}
	}
	switch {
	case err == nil, errors.Is(err, queue.ErrBackoff):
		endSpan(span, nil)
	case errors.Is(err, queue.ErrBlocked):
		endSpan(span, nil)
		d.log.DebugContext(ctx, "sending blocked", "error", err)
	default:
		endSpan(span, err)
		d.log.WarnContext(ctx, "send failed, will retry", "error", err)
	}
}

func (d *Daemon) heartbeat(ctx context.Context, deviceID string) {
	discarded, err := d.channels.Discarded(ctx)
	if err != nil {
		d.log.WarnContext(ctx, "heartbeat skipped", "error", err)
		return
	}
	_, err = d.api.SendHeartbeat(ctx, api.Heartbeat{
		DeviceID:          deviceID,
		CLIVersion:        d.version,
		Collectors:        []api.CollectorStatus{}, // estado por recolector: P1.4a
		DiscardedChannels: discarded,
	})
	switch {
	case err == nil:
	case errors.Is(err, api.ErrSessionExpired), errors.Is(err, api.ErrUnauthorized):
		d.blockOn(ctx, queue.BlockedSessionExpired, err)
	case errors.Is(err, api.ErrForbidden):
		d.blockOn(ctx, queue.BlockedForbidden, err)
	default:
		d.log.WarnContext(ctx, "heartbeat failed", "error", err)
	}
}

func (d *Daemon) blockOn(ctx context.Context, reason string, cause error) {
	if err := queue.Block(ctx, d.db, reason, cause, d.now()); err != nil {
		d.log.ErrorContext(ctx, "cannot record blocked state", "error", err)
	}
}

func endSpan(span trace.Span, err error) {
	if err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, err.Error())
	}
	span.End()
}

// metrics son las métricas de negocio del CLI (forge.cli.*, D130), sin
// atributos de persona.
type metrics struct {
	read, enqueued, discarded, sent, rejected metric.Int64Counter
	queueSize                                 metric.Int64Gauge
}

func newMetrics() (metrics, error) {
	m := otel.Meter(telemetry.Scope)
	var out metrics
	var errs []error
	counter := func(name, desc string) metric.Int64Counter {
		c, err := m.Int64Counter(name, metric.WithDescription(desc), metric.WithUnit("{event}"))
		errs = append(errs, err)
		return c
	}
	out.read = counter("forge.cli.events.read", "Consumos leídos de las fuentes")
	out.enqueued = counter("forge.cli.events.enqueued", "Consumos encolados para enviar")
	out.discarded = counter("forge.cli.events.discarded", "Consumos descartados por canal (D58)")
	out.sent = counter("forge.cli.events.sent", "Consumos que el servidor ya tiene")
	out.rejected = counter("forge.cli.events.rejected", "Consumos rechazados por el servidor")
	g, err := m.Int64Gauge("forge.cli.queue.size", metric.WithDescription("Consumos pendientes de enviar"), metric.WithUnit("{event}"))
	errs = append(errs, err)
	out.queueSize = g
	if err := errors.Join(errs...); err != nil {
		return metrics{}, fmt.Errorf("create metrics: %w", err)
	}
	return out, nil
}
