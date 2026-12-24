package receiver

import (
	"context"
	"errors"
	"fmt"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/metric"
	"go.opentelemetry.io/otel/trace"

	"github.com/hiberus-industria/forge/cli/internal/journal"
	"github.com/hiberus-industria/forge/cli/internal/telemetry"
)

func tracer() trace.Tracer { return otel.Tracer(telemetry.Scope) }

// metrics son las del receptor (D130). Nunca llevan el nombre ni el valor de un
// atributo recibido.
type metrics struct {
	requests, received, dropped metric.Int64Counter
	write                       metric.Float64Histogram
}

func newMetrics() (metrics, error) {
	m := otel.Meter(telemetry.Scope)
	var out metrics
	var errs [4]error
	out.requests, errs[0] = m.Int64Counter("forge.cli.receiver.requests",
		metric.WithDescription("Peticiones al puerto de telemetría"), metric.WithUnit("{request}"))
	out.received, errs[1] = m.Int64Counter("forge.cli.signals.received",
		metric.WithDescription("Señales guardadas en el diario"), metric.WithUnit("{signal}"))
	out.dropped, errs[2] = m.Int64Counter("forge.cli.signals.dropped",
		metric.WithDescription("Señales que no están en la lista blanca (D4)"), metric.WithUnit("{signal}"))
	out.write, errs[3] = m.Float64Histogram("forge.cli.journal.write.duration",
		metric.WithDescription("Lo que tarda en estar en el disco lo de una petición"), metric.WithUnit("s"))
	if err := errors.Join(errs[:]...); err != nil {
		return metrics{}, fmt.Errorf("create metrics: %w", err)
	}
	return out, nil
}

func (m metrics) request(ctx context.Context, route string, code int) {
	m.requests.Add(ctx, 1, metric.WithAttributes(attribute.String("http.route", route), attribute.Int("http.response.status_code", code)))
}

func (m metrics) wrote(ctx context.Context, d time.Duration) { m.write.Record(ctx, d.Seconds()) }

func (m metrics) signals(ctx context.Context, lines []journal.Line, dropped int) {
	for _, l := range lines {
		m.received.Add(ctx, 1, metric.WithAttributes(attribute.String("source", l.Source), attribute.String("kind", string(l.Kind))))
	}
	if dropped > 0 {
		m.dropped.Add(ctx, int64(dropped))
	}
}
