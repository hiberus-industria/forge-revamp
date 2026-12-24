// Package daemon es el bucle de fondo del CLI (08 § Daemon): en cada pasada
// lee las fuentes, filtra por canal, encola, envía y manda el heartbeat.
//
// El uso sale del diario de señales (translate.Runner). En un equipo que viene de un
// CLI sin telemetría siguen los recolectores (collect.Runner) hasta que el puerto
// atiende; entonces hacen su última pasada y se activan las herramientas
// (internal/activation). Nunca las dos cosas: contarían dos veces.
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

	"github.com/hiberus-industria/forge/cli/internal/activation"
	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/channels"
	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/ctxcache"
	"github.com/hiberus-industria/forge/cli/internal/device"
	"github.com/hiberus-industria/forge/cli/internal/doctor"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/semver"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
	"github.com/hiberus-industria/forge/cli/internal/telemetry"
	"github.com/hiberus-industria/forge/cli/internal/translate"
)

// Ajustes del daemon en settings.
const (
	// LastPassKey es la hora (RFC 3339) de la última pasada completa.
	LastPassKey = "daemon_last_pass_at"
	// LastSentKey es la hora de la última pasada que envió algún lote.
	LastSentKey = "daemon_last_sent_at"
	// MinCLIVersionKey es la última versión mínima del CLI que dio el
	// servidor en el heartbeat (forge doctor la compara sin red).
	MinCLIVersionKey = "min_cli_version"
)

// channelsMaxAge es cada cuánto se pide de nuevo la lista de canales.
const channelsMaxAge = 15 * time.Minute

// API es lo que el daemon usa del servidor, además del envío.
type API interface {
	channels.Lister
	SendHeartbeat(ctx context.Context, hb api.Heartbeat) (api.HeartbeatReply, error)
}

// QuickContextEvery es cada cuánto mira el daemon, entre pasadas, si la
// statusline pidió un repo y una rama que aún no tiene en la caché.
const QuickContextEvery = 5 * time.Second

// Daemon reúne las piezas de una pasada.
type Daemon struct {
	db     *sql.DB
	queue  *queue.Queue
	sender *queue.Sender
	// beat espacia los heartbeats que fallan, como el envío.
	beat        queue.Backoff
	channels    *channels.Store
	api         API
	runner      *collect.Runner
	registry    collect.Registry
	translators *translate.Runner
	version     string
	// activation deja el equipo al día tras actualizarse (nil = nunca);
	// nextActivation espacia los intentos si falla una herramienta.
	activation     Activation
	nextActivation time.Time
	lastPortError  string
	// failedReads son las pasadas seguidas en que ha fallado algún recolector.
	failedReads int
	// update instala la última versión del CLI (nil = nunca); wantUpdate lo
	// pide el heartbeat y lastUpdate limita los intentos a uno por hora.
	update     func(ctx context.Context) error
	wantUpdate bool
	lastUpdate time.Time
	// diagnose ejecuta y guarda las comprobaciones de forge doctor (nil =
	// nunca); lastDoctor limita a una por hora.
	diagnose   func(ctx context.Context) error
	lastDoctor time.Time
	// contexts es la caché de contexto de la statusline y el toast (nil =
	// sin caché); contextAPI la rellena.
	contexts   *ctxcache.Cache
	contextAPI ctxcache.Fetcher
	log        *slog.Logger
	tracer     trace.Tracer
	m          metrics
	now        func() time.Time
}

// Config son las dependencias del daemon.
type Config struct {
	DB       *sql.DB
	API      API
	Ingester queue.Ingester
	// Translators traduce el diario de señales.
	Translators *translate.Runner
	// Collectors, Env y Policy son lo que leía un CLI sin telemetría: solo se usan
	// mientras el equipo no pasa a ella. Sin recolectores, nunca.
	Collectors collect.Registry
	Env        collect.Env
	Policy     collect.Policy
	Version    string
	Log        *slog.Logger
	// Activation deja al día el servicio y las herramientas tras actualizarse el CLI
	// (08 § Actualización, paso 7). nil = nunca (desarrollo).
	Activation Activation
	// Update instala la última versión del CLI y avisa del reinicio
	// (internal/update). Se llama cuando el heartbeat trae un minCliVersion
	// mayor o una relectura que pide un CLI más nuevo. nil = sin
	// auto-actualización (desarrollo).
	Update func(ctx context.Context) error
	// Doctor ejecuta las comprobaciones de forge doctor y guarda el informe
	// (internal/doctor): al arrancar y cada hora. El heartbeat envía el
	// último guardado, sea suyo o de un forge doctor. nil = sin comprobación.
	Doctor func(ctx context.Context) error
	// Contexts es la caché de contexto de la statusline, el toast y forge
	// status (05 § Contexto para statusline / toast); ContextAPI la rellena
	// con GET /v1/me/context. nil = sin caché.
	Contexts   *ctxcache.Cache
	ContextAPI ctxcache.Fetcher
}

// Activation es lo que el daemon usa de internal/activation.
type Activation interface {
	// Lock retiene la activación; service.ErrLocked si la tiene otro.
	Lock(ctx context.Context) (*service.Lock, error)
	// Run activa lo que falte. service.ErrRelay: hay otro daemon listo, y este sale.
	Run(ctx context.Context) (activation.Report, error)
}

// doctorEvery es cada cuánto comprueba el daemon lo mismo que forge doctor.
const doctorEvery = time.Hour

// maxFailedReads son las pasadas seguidas que se espera a que los recolectores lean lo último sin
// fallos antes de retirarlos. Después se retiran igual: uno que falla siempre no puede dejar el
// equipo sin activar.
const maxFailedReads = 5

// updateRetry es cada cuánto se reintenta una auto-actualización fallida, y configurar una
// herramienta que falla.
const updateRetry = time.Hour

// New crea un daemon.
func New(c Config) (*Daemon, error) {
	q := queue.New(c.DB)
	m, err := newMetrics()
	if err != nil {
		return nil, err
	}
	return &Daemon{
		db:          c.DB,
		queue:       q,
		sender:      queue.NewSender(c.DB, q, c.Ingester),
		channels:    channels.NewStore(c.DB),
		api:         c.API,
		runner:      collect.NewRunner(c.DB, c.Env, c.Policy, c.Log),
		registry:    c.Collectors,
		translators: c.Translators,
		version:     c.Version,
		activation:  c.Activation,
		update:      c.Update,
		diagnose:    c.Doctor,
		contexts:    c.Contexts,
		contextAPI:  c.ContextAPI,
		log:         c.Log,
		tracer:      otel.Tracer(telemetry.Scope),
		m:           m,
		now:         time.Now,
	}, nil
}

// Run hace una pasada al arrancar y otra cada interval hasta que se cancela
// ctx o hay otro daemon listo para ocupar su sitio (service.ErrRelay).
func (d *Daemon) Run(ctx context.Context, interval time.Duration) error {
	t := time.NewTicker(interval)
	defer t.Stop()
	quick := time.NewTicker(QuickContextEvery)
	defer quick.Stop()
	for {
		err := d.Pass(ctx)
		if errors.Is(err, service.ErrRelay) {
			return err
		}
		if err != nil && !errors.Is(err, context.Canceled) {
			d.log.WarnContext(ctx, "daemon pass failed", "error", err)
		}
	wait:
		for {
			select {
			case <-ctx.Done():
				return nil
			case <-t.C:
				break wait
			case <-quick.C:
				d.QuickContexts(ctx)
			}
		}
	}
}

// QuickContexts pide el contexto de los repos y ramas que la statusline o
// forge context pidieron y la caché aún no tiene: la primera vez en una rama
// la tarea aparece en segundos, no en la siguiente pasada.
func (d *Daemon) QuickContexts(ctx context.Context) {
	if d.contexts == nil {
		return
	}
	if _, err := device.ID(ctx, d.db); err != nil {
		return
	}
	if b, err := d.sender.Blocked(ctx); err != nil || b != nil {
		return
	}
	d.refreshContexts(ctx, true)
}

// refreshContexts refresca la caché de contexto (05 § Contexto para
// statusline / toast). Un fallo solo se registra: la caché vieja sigue
// sirviendo.
func (d *Daemon) refreshContexts(ctx context.Context, onlyMissing bool) {
	if d.contexts == nil || d.contextAPI == nil {
		return
	}
	deviceID, err := device.ID(ctx, d.db)
	if err != nil {
		d.log.WarnContext(ctx, "context refresh skipped", "error", err)
		return
	}
	wanted, err := d.contexts.Wanted()
	if err != nil {
		d.log.WarnContext(ctx, "cannot list wanted contexts", "error", err)
		return
	}
	ctx, span := d.tracer.Start(ctx, "forge.context.refresh")
	n, err := d.contexts.Refresh(ctx, d.contextAPI, deviceID, wanted, onlyMissing)
	span.SetAttributes(attribute.Int("forge.context.fetched", n))
	endSpan(span, err)
	if err != nil {
		d.log.WarnContext(ctx, "context refresh failed", "error", err)
	}
}

// writeContextStatus guarda en la caché los recolectores en pausa o sin
// probar (D104) y el bloqueo del envío: la statusline los enseña sin abrir
// state.db.
func (d *Daemon) writeContextStatus(ctx context.Context, collecting bool, blocked *queue.Blocked) {
	if d.contexts == nil {
		return
	}
	states, err := d.collectorStates(ctx, collecting)
	if err != nil {
		d.log.WarnContext(ctx, "cannot read collector states", "error", err)
		return
	}
	var cs []ctxcache.Collector
	for _, st := range states {
		if st.Detected && (st.Status == collect.StatusPaused || st.Status == collect.StatusUntested) {
			cs = append(cs, ctxcache.Collector{Kind: st.Kind, Version: st.HarnessVersion, Status: st.Status})
		}
	}
	reason := ""
	if blocked != nil {
		reason = blocked.Reason
	}
	if err := d.contexts.SetStatus(ctx, cs, reason); err != nil {
		d.log.WarnContext(ctx, "cannot write context status", "error", err)
	}
}

// Pass es una pasada completa. Los fallos de envío y de heartbeat se registran
// pero no la paran: la cola los reintenta en la siguiente.
func (d *Daemon) Pass(ctx context.Context) (err error) {
	ctx, span := d.tracer.Start(ctx, "forge.daemon.pass")
	defer func() { endSpan(span, err) }()

	// Sin dispositivo no se lee nada.
	if _, err := device.ID(ctx, d.db); err != nil {
		return err
	}

	collecting, err := d.read(ctx)
	if err != nil {
		return err
	}
	d.flush(ctx)
	d.doctor(ctx)
	// Con el envío bloqueado (sesión, dispositivo o cuenta, D216) el
	// heartbeat también fallaría: se espera al próximo forge login.
	b, err := d.sender.Blocked(ctx)
	if err != nil {
		return err
	}
	if b == nil {
		d.heartbeat(ctx, collecting)
		d.refreshContexts(ctx, false)
	}
	// El heartbeat puede haber bloqueado el envío (sesión caducada).
	if b, err = d.sender.Blocked(ctx); err != nil {
		return err
	}
	d.writeContextStatus(ctx, collecting, b)
	if s, err := d.queue.Stats(ctx); err == nil {
		d.m.queueSize.Record(ctx, s.Pending)
	}
	if err := d.mark(ctx, LastPassKey); err != nil {
		return err
	}
	d.selfUpdate(ctx)
	return nil
}

// selfUpdate instala la última versión si el servidor pide un CLI más nuevo
// (08 § Actualización). Tras instalarla, la señal de reinicio hace que el
// daemon vuelva con el binario nuevo; un fallo se reintenta en una hora.
func (d *Daemon) selfUpdate(ctx context.Context) {
	if !d.wantUpdate || d.update == nil || (!d.lastUpdate.IsZero() && d.now().Sub(d.lastUpdate) < updateRetry) {
		return
	}
	d.lastUpdate = d.now()
	ctx, span := d.tracer.Start(ctx, "forge.cli.self_update")
	d.log.InfoContext(ctx, "server requires a newer CLI, updating", "version", d.version)
	err := d.update(ctx)
	endSpan(span, err)
	if err != nil {
		d.log.WarnContext(ctx, "self-update failed, will retry", "error", err, "retry_in", updateRetry.String())
		return
	}
	d.wantUpdate = false
}

// doctor ejecuta las comprobaciones de forge doctor si toca (al arrancar y
// cada hora); su informe va en el heartbeat. Un fallo solo se registra.
func (d *Daemon) doctor(ctx context.Context) {
	if d.diagnose == nil || (!d.lastDoctor.IsZero() && d.now().Sub(d.lastDoctor) < doctorEvery) {
		return
	}
	d.lastDoctor = d.now()
	ctx, span := d.tracer.Start(ctx, "forge.doctor.run")
	err := d.diagnose(ctx)
	endSpan(span, err)
	if err != nil {
		d.log.WarnContext(ctx, "doctor checks failed", "error", err)
	}
}

// needs dice si min es posterior a la versión en uso (una compilación de
// desarrollo nunca lo necesita).
func (d *Daemon) needs(minVersion string) bool {
	c, ok := semver.Compare(d.version, minVersion)
	return ok && c < 0
}

// mark guarda la hora de un hito para forge status.
func (d *Daemon) mark(ctx context.Context, key string) error {
	return statedb.Set(ctx, d.db, key, d.now().UTC().Format(time.RFC3339))
}

// SetClock cambia el reloj del daemon y del ejecutor (tests).
func (d *Daemon) SetClock(now func() time.Time) {
	d.now = now
	d.runner.SetClock(now)
	d.translators.SetClock(now)
}

// read encola el uso nuevo y, si a esta versión le falta algo por activar, lo activa.
// collecting dice si lo siguen leyendo los recolectores.
func (d *Daemon) read(ctx context.Context) (collecting bool, err error) {
	if err := activation.Adopt(ctx, d.db); err != nil {
		return false, err
	}
	stage, err := activation.Load(ctx, d.db, d.version)
	if err != nil {
		return false, err
	}
	collecting = stage.Collecting && len(d.registry) > 0
	if !collecting {
		if err := d.translate(ctx); err != nil {
			return false, err
		}
	}
	if !collecting && !stage.Pending || d.activation == nil {
		if collecting {
			_, err = d.collect(ctx)
		}
		return collecting, err
	}
	// Con los recolectores, el bloqueo va de antes de leer a después de activar: nadie
	// configura una herramienta mientras leen, y activar viene justo detrás de su última pasada.
	lock, err := d.activation.Lock(ctx)
	if errors.Is(err, service.ErrLocked) {
		d.log.InfoContext(ctx, "forge setup is configuring the tools: waiting for the next pass")
		return collecting, nil
	}
	if err != nil {
		return collecting, err
	}
	defer func() { err = errors.Join(err, lock.Unlock()) }()
	if collecting {
		// Otro pudo activar mientras se esperaba.
		if stage, err = activation.Load(ctx, d.db, d.version); err != nil || !stage.Collecting {
			return false, err
		}
		if read, err := d.collect(ctx); err != nil || !read {
			return true, err
		}
	}
	if stage.Pending {
		if err := d.activate(ctx); err != nil {
			return collecting, err
		}
		stage, err = activation.Load(ctx, d.db, d.version)
	}
	return collecting && stage.Collecting, err
}

// activate deja el equipo al día. Un fallo solo se registra: se repite en la pasada
// siguiente o, si es de una herramienta, en una hora. Solo devuelve service.ErrRelay.
func (d *Daemon) activate(ctx context.Context) error {
	if d.now().Before(d.nextActivation) {
		return nil
	}
	ctx, span := d.tracer.Start(ctx, "forge.activation.run")
	r, err := d.activation.Run(ctx)
	if errors.Is(err, service.ErrRelay) {
		endSpan(span, nil)
		d.log.InfoContext(ctx, "leaving the place to the daemon of the service")
		return err
	}
	endSpan(span, err)
	if err != nil {
		if err.Error() != d.lastPortError { // una vez, no en cada pasada
			d.log.WarnContext(ctx, "tools not configured, will retry", "error", err)
			d.lastPortError = err.Error()
		}
		return nil
	}
	d.lastPortError = ""
	for _, t := range r.Tools {
		d.log.InfoContext(ctx, "tool configuration", "tool", t.Kind, "state", string(t.State), "files", len(t.Files))
		d.m.configured.Add(ctx, 1, metric.WithAttributes(attribute.String("forge.tool", t.Kind), attribute.String("forge.state", string(t.State))))
	}
	if r.Failed() && !r.Waiting() {
		d.nextActivation = d.now().Add(updateRetry)
	}
	return nil
}

// channelFilter es la lista de canales: sin ella no se lee nada (ok = false), para no
// descartar uso por error (08 § Daemon, D58). fresh = recién traída.
func (d *Daemon) channelFilter(ctx context.Context, maxAge time.Duration) (f channels.Filter, fresh, ok bool, err error) {
	f, fresh, err = d.channels.Refresh(ctx, d.api, maxAge)
	if errors.Is(err, channels.ErrNoList) {
		d.log.InfoContext(ctx, "no channel list yet: nothing is read", "error", err)
		return f, false, false, nil
	}
	return f, fresh, err == nil, err
}

// collect pasa por todos los recolectores. read dice si han leído todo lo que había, o si ya se ha
// esperado bastante al que falla (maxFailedReads).
func (d *Daemon) collect(ctx context.Context) (read bool, err error) {
	filter, _, ok, err := d.channelFilter(ctx, channelsMaxAge)
	if err != nil || !ok {
		return false, err
	}
	failed := false
	for _, c := range d.registry {
		if err := d.collectOne(ctx, c, filter); err != nil {
			failed = true
			// Un fallo pasajero de un recolector no para a los demás; su
			// cursor no se movió.
			d.log.WarnContext(ctx, "collector failed", "collector", c.Kind(), "error", err)
		}
	}
	if !failed {
		d.failedReads = 0
		return true, nil
	}
	d.failedReads++
	return d.failedReads >= maxFailedReads, nil
}

// translate pasa por todas las herramientas del diario de señales. Una relectura puede
// pedirse por un canal recién mapeado (D58): necesita la lista recién traída y, si no se
// puede traer, espera a otra pasada.
func (d *Daemon) translate(ctx context.Context) error {
	rereads, err := d.translators.Rereads(ctx)
	if err != nil {
		return err
	}
	maxAge := channelsMaxAge
	if rereads {
		maxAge = 0
	}
	filter, fresh, ok, err := d.channelFilter(ctx, maxAge)
	if err != nil || !ok {
		return err
	}
	if rereads && !fresh {
		d.log.InfoContext(ctx, "cannot update the channel list: rereads wait for the next pass")
	}
	for _, t := range d.translators.Tools() {
		if err := d.translateOne(ctx, t, filter, rereads && fresh); err != nil {
			// El fallo de una no para a las demás: lo suyo sigue en el diario.
			d.log.WarnContext(ctx, "translation failed", "source", t.Source, "error", err)
		}
	}
	return nil
}

func (d *Daemon) translateOne(ctx context.Context, t translate.Tool, filter channels.Filter, rereads bool) (err error) {
	ctx, span := d.tracer.Start(ctx, "forge.signals.translate", trace.WithAttributes(attribute.String("forge.source", t.Source)))
	defer func() { endSpan(span, err) }()
	reports, err := d.translators.Pass(ctx, t, filter, rereads)
	for _, r := range reports {
		d.m.translated(ctx, r)
		if len(r.Malformed)+len(r.Unknown)+r.Missing > 0 {
			d.log.WarnContext(ctx, "signals that Forge does not understand or did not get", "tool", r.Kind,
				"malformed", r.Malformed, "unknown_attributes", len(r.Unknown), "missing", r.Missing)
		}
	}
	return err
}

func (d *Daemon) collectOne(ctx context.Context, c collect.Collector, filter channels.Filter) (err error) {
	kind := attribute.String("forge.collector", c.Kind())
	ctx, span := d.tracer.Start(ctx, "forge.collector.collect", trace.WithAttributes(kind))
	defer func() { endSpan(span, err) }()

	var enqueued, discardedTotal int64
	sink := func(ctx context.Context, tx *sql.Tx, events []event.UsageEvent) error {
		keep, discarded := filter.Split(events)
		n, err := d.queue.EnqueueTx(ctx, tx, keep)
		if err != nil {
			return err
		}
		enqueued = int64(n)
		for _, k := range discarded {
			discardedTotal += k
		}
		return channels.AddDiscardedTo(ctx, tx, discarded)
	}
	out, err := d.runner.Run(ctx, c, sink)
	span.SetAttributes(attribute.String("forge.collector.status", out.Status), attribute.Bool("forge.collector.ran", out.Ran))
	if err != nil {
		return err
	}
	attrs := metric.WithAttributes(kind)
	d.m.read.Add(ctx, int64(out.Events), attrs)
	d.m.malformed.Add(ctx, int64(out.Malformed), attrs)
	if out.Status == collect.StatusPaused || out.Held {
		return nil // nada de esta pasada se encoló
	}
	d.m.enqueued.Add(ctx, enqueued, attrs)
	d.m.discarded.Add(ctx, discardedTotal, attrs)
	return nil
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
	case queue.BlockReason(err) != "":
		span.SetAttributes(attribute.String("forge.sending.blocked_reason", queue.BlockReason(err)))
		endSpan(span, err)
		d.log.WarnContext(ctx, "sending stopped", "reason", queue.BlockReason(err), "error", err)
	default:
		endSpan(span, err)
		d.log.WarnContext(ctx, "send failed, will retry", "error", err)
	}
}

// heartbeat envía el estado del dispositivo. Un fallo sigue las reglas del
// envío (D216): lo para solo por sus tres motivos; el resto espera y se repite.
func (d *Daemon) heartbeat(ctx context.Context, collecting bool) {
	if !d.beat.Ready(d.now()) {
		return
	}
	discarded, err := d.channels.Discarded(ctx)
	if err != nil {
		d.log.WarnContext(ctx, "heartbeat skipped", "error", err)
		return
	}
	rejected, err := d.queue.Rejected(ctx)
	if err != nil {
		d.log.WarnContext(ctx, "heartbeat skipped", "error", err)
		return
	}
	statuses, err := d.collectorStatuses(ctx, collecting)
	if err != nil {
		d.log.WarnContext(ctx, "heartbeat skipped", "error", err)
		return
	}
	done, err := translate.ResyncDone(ctx, d.db)
	if err != nil {
		d.log.WarnContext(ctx, "heartbeat skipped", "error", err)
		return
	}
	report, _, err := doctor.Load(ctx, d.db)
	if err != nil {
		d.log.WarnContext(ctx, "heartbeat skipped", "error", err)
		return
	}
	// Se lee aquí y no al empezar la pasada: forge login puede haberlo cambiado.
	deviceID, err := device.ID(ctx, d.db)
	if err != nil {
		d.log.WarnContext(ctx, "heartbeat skipped", "error", err)
		return
	}
	reply, err := d.api.SendHeartbeat(ctx, api.Heartbeat{
		DeviceID:          deviceID,
		CLIVersion:        d.version,
		Collectors:        statuses,
		DiscardedChannels: discarded,
		Rejected:          rejected,
		Doctor:            report,
		ResyncDone:        done,
	})
	switch reason := queue.BlockReason(err); {
	case err == nil:
		d.beat.Reset()
		if reply.MinCLIVersion != "" {
			if err := statedb.Set(ctx, d.db, MinCLIVersionKey, reply.MinCLIVersion); err != nil {
				d.log.WarnContext(ctx, "cannot record minimum CLI version", "error", err)
			}
		}
		if d.needs(reply.MinCLIVersion) {
			d.wantUpdate = true
		}
		d.acceptResyncs(ctx, reply.ResyncRequests)
		if err := translate.ForgetResyncDone(ctx, d.db, done); err != nil {
			d.log.WarnContext(ctx, "cannot clear confirmed resyncs", "error", err)
		}
	case reason != "":
		stopped, serr := queue.Stop(ctx, d.db, deviceID, err, d.now())
		if serr != nil {
			d.log.ErrorContext(ctx, "cannot record blocked state", "error", serr)
		}
		if stopped {
			d.log.WarnContext(ctx, "sending stopped", "reason", reason, "error", err)
		}
	default:
		d.beat.Fail(d.now(), err)
		d.log.WarnContext(ctx, "heartbeat failed", "error", err)
	}
}

// collectorStates es el estado de los recolectores, si son los que leen: después se queda
// como estaba y no dice nada.
func (d *Daemon) collectorStates(ctx context.Context, collecting bool) ([]collect.State, error) {
	if !collecting {
		return nil, nil
	}
	return collect.ListStates(ctx, d.db)
}

// collectorStatuses es el estado de cada recolector de este CLI para el
// heartbeat (08 § Daemon, D104).
func (d *Daemon) collectorStatuses(ctx context.Context, collecting bool) ([]api.CollectorStatus, error) {
	states, err := d.collectorStates(ctx, collecting)
	if err != nil {
		return nil, err
	}
	out := []api.CollectorStatus{}
	for _, st := range states {
		c, ok := d.registry.Find(st.Kind)
		if !ok {
			continue // un recolector que este CLI ya no tiene
		}
		out = append(out, CollectorStatus(st, c.Tested()))
	}
	return out, nil
}

// CollectorStatus traduce el estado local al del heartbeat.
func CollectorStatus(st collect.State, tested collect.VersionRange) api.CollectorStatus {
	cs := api.CollectorStatus{
		ToolKind:  st.Kind,
		Detected:  st.Detected,
		State:     st.Status,
		Malformed: map[string]int{},
	}
	if st.HarnessVersion != "" {
		v := st.HarnessVersion
		cs.HarnessVersion = &v
	}
	if tested.Min != "" || tested.Max != "" {
		r := api.TestedRange{}
		if tested.Min != "" {
			r.Min = &tested.Min
		}
		if tested.Max != "" {
			r.Max = &tested.Max
		}
		cs.TestedRange = &r
	}
	if st.Status != collect.StatusOK {
		since := st.StatusSince
		cs.Since = &since
	}
	if st.Reason != "" {
		reason := st.Reason
		cs.Reason = &reason
	}
	for k, n := range st.Malformed {
		cs.Malformed[k] = int(n)
	}
	if !st.LastEventAt.IsZero() {
		t := st.LastEventAt
		cs.LastEventAt = &t
	}
	return cs
}

// acceptResyncs anota las relecturas que pide el servidor (D104): las aplica
// el ejecutor en la siguiente pasada y se confirman en el
// heartbeat siguiente. Las que exigen un CLI más nuevo esperan a que el
// daemon se actualice (el servidor las repite hasta que se confirman).
func (d *Daemon) acceptResyncs(ctx context.Context, reqs []api.ResyncRequest) {
	for _, r := range reqs {
		if !d.translators.Knows(r.ToolKind) {
			d.log.WarnContext(ctx, "resync for unknown tool ignored", "tool", r.ToolKind)
			continue
		}
		if d.needs(r.MinCLIVersion) {
			d.log.InfoContext(ctx, "resync needs a newer CLI", "tool", r.ToolKind, "minCliVersion", r.MinCLIVersion)
			d.wantUpdate = true
			continue
		}
		since, err := translate.ParseSince(r.Since)
		if err != nil {
			d.log.WarnContext(ctx, "resync with invalid date ignored", "tool", r.ToolKind, "error", err)
			continue
		}
		if err := translate.RequestResync(ctx, d.db, translate.Resync{ID: r.ID, Kind: r.ToolKind, Since: since}, d.now()); err != nil {
			d.log.WarnContext(ctx, "cannot record resync", "error", err)
		}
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
	read, malformed, enqueued, discarded, sent, rejected metric.Int64Counter
	missing, unknown, configured                         metric.Int64Counter
	queueSize, waiting                                   metric.Int64Gauge
}

// translated suma lo que ha visto una pasada de los traductores.
func (m metrics) translated(ctx context.Context, r translate.Report) {
	tool := attribute.String("forge.tool", r.Kind)
	attrs := metric.WithAttributes(tool)
	m.read.Add(ctx, int64(r.Calls), attrs)
	m.enqueued.Add(ctx, int64(r.Queued), attrs)
	m.missing.Add(ctx, int64(r.Missing), attrs)
	m.waiting.Record(ctx, int64(r.Waiting), attrs)
	for reason, n := range r.Malformed {
		m.malformed.Add(ctx, int64(n), metric.WithAttributes(tool, attribute.String("forge.reason", reason)))
	}
	for _, n := range r.Discarded {
		m.discarded.Add(ctx, n, attrs)
	}
	for _, n := range r.Unknown { // sin su nombre: lo pone el fabricante
		m.unknown.Add(ctx, int64(n), attrs)
	}
}

func newMetrics() (metrics, error) {
	m := otel.Meter(telemetry.Scope)
	var out metrics
	var errs []error
	count := func(name, desc, unit string) metric.Int64Counter {
		c, err := m.Int64Counter(name, metric.WithDescription(desc), metric.WithUnit(unit))
		errs = append(errs, err)
		return c
	}
	counter := func(name, desc string) metric.Int64Counter { return count(name, desc, "{event}") }
	out.read = counter("forge.cli.events.read", "Consumos leídos de las fuentes")
	out.malformed = counter("forge.cli.events.malformed", "Registros descartados por malformados (D104)")
	out.enqueued = counter("forge.cli.events.enqueued", "Consumos encolados para enviar")
	out.discarded = counter("forge.cli.events.discarded", "Consumos descartados por canal (D58)")
	out.sent = counter("forge.cli.events.sent", "Consumos que el servidor ya tiene")
	out.rejected = counter("forge.cli.events.rejected", "Consumos rechazados por el servidor")
	out.missing = count("forge.cli.signals.missing", "Señales que la herramienta numeró y no han llegado (D104)", "{signal}")
	out.unknown = count("forge.cli.signals.unknown_attributes", "Atributos de una llamada que la lista blanca no conoce (D104)", "{attribute}")
	out.configured = count("forge.cli.tools.configured", "Herramientas revisadas tras actualizar el CLI, por cómo quedan (D211)", "{tool}")
	gauge := func(name, desc string) metric.Int64Gauge {
		g, err := m.Int64Gauge(name, metric.WithDescription(desc), metric.WithUnit("{event}"))
		errs = append(errs, err)
		return g
	}
	out.queueSize = gauge("forge.cli.queue.size", "Consumos pendientes de enviar")
	out.waiting = gauge("forge.cli.events.waiting", "Llamadas que esperan su carpeta")
	if err := errors.Join(errs...); err != nil {
		return metrics{}, fmt.Errorf("create metrics: %w", err)
	}
	return out, nil
}
