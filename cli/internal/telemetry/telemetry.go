// Package telemetry configura la telemetría propia del CLI (D130): trazas,
// métricas y logs por OTLP con las variables estándar OTEL_*. Solo exporta si
// OTEL_EXPORTER_OTLP_ENDPOINT está definido y no es el propio receptor (desarrollo
// con Aspire); en los equipos de la gente no sale nada y el diagnóstico es
// ~/forge/logs, status y el heartbeat (08 § Errores y telemetría propia).
package telemetry

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"

	"go.opentelemetry.io/contrib/bridges/otelslog"
	"go.opentelemetry.io/contrib/exporters/autoexport"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/propagation"
	sdklog "go.opentelemetry.io/otel/sdk/log"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	semconv "go.opentelemetry.io/otel/semconv/v1.37.0"
)

// ServiceName es el service.name por defecto (OTEL_SERVICE_NAME lo cambia).
const ServiceName = "forge-cli"

// Scope es el nombre del instrumentation scope de spans, métricas y logs.
const Scope = "github.com/hiberus-industria/forge/cli"

// Shutdown vacía y cierra los exportadores.
type Shutdown func(context.Context) error

// endpointVars son las variables que dicen adónde va cada señal, la general primero.
var endpointVars = []string{
	"OTEL_EXPORTER_OTLP_ENDPOINT", "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", "OTEL_EXPORTER_OTLP_METRICS_ENDPOINT", "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT",
}

// Enabled dice si hay destino OTLP configurado y ninguna señal va al receptor de Forge, que
// atiende en port: la herramienta que lanza un proceso le pasa las variables que le puso
// Forge, y Forge se enviaría su telemetría a sí mismo.
func Enabled(port int) bool {
	return os.Getenv(endpointVars[0]) != "" && !slices.ContainsFunc(endpointVars, func(name string) bool { return toReceiver(os.Getenv(name), port) })
}

func toReceiver(endpoint string, port int) bool {
	u, err := url.Parse(endpoint)
	if err != nil || u.Port() != strconv.Itoa(port) {
		return false
	}
	ip := net.ParseIP(u.Hostname())
	return strings.EqualFold(u.Hostname(), "localhost") || ip != nil && ip.IsLoopback()
}

// Setup instala los proveedores globales de OpenTelemetry y devuelve el logger
// de la aplicación: siempre escribe en out y, con OTLP, también en OTel. port es el del
// receptor de Forge en este equipo.
// Sin OTLP los proveedores globales siguen siendo no-op.
func Setup(ctx context.Context, version string, port int, out io.Writer, level slog.Level) (*slog.Logger, Shutdown, error) {
	local := slog.NewTextHandler(out, &slog.HandlerOptions{Level: level})
	if !Enabled(port) {
		return slog.New(local), func(context.Context) error { return nil }, nil
	}
	// Sin schema propio: así no choca con el del SDK al actualizarlo (Merge falla si difieren).
	res, err := resource.Merge(resource.Default(), resource.NewSchemaless(
		semconv.ServiceName(ServiceName), semconv.ServiceVersion(version)))
	if err != nil {
		return nil, nil, fmt.Errorf("build otel resource: %w", err)
	}
	// OTEL_SERVICE_NAME y OTEL_RESOURCE_ATTRIBUTES ganan a los valores por defecto.
	if env, err := resource.New(ctx, resource.WithFromEnv()); err == nil {
		if merged, err := resource.Merge(res, env); err == nil {
			res = merged
		}
	}

	spans, err := autoexport.NewSpanExporter(ctx)
	if err != nil {
		return nil, nil, fmt.Errorf("create span exporter: %w", err)
	}
	tp := sdktrace.NewTracerProvider(sdktrace.WithBatcher(spans), sdktrace.WithResource(res))

	reader, err := autoexport.NewMetricReader(ctx)
	if err != nil {
		return nil, nil, errors.Join(fmt.Errorf("create metric reader: %w", err), tp.Shutdown(ctx))
	}
	mp := sdkmetric.NewMeterProvider(sdkmetric.WithReader(reader), sdkmetric.WithResource(res))

	logs, err := autoexport.NewLogExporter(ctx)
	if err != nil {
		return nil, nil, errors.Join(fmt.Errorf("create log exporter: %w", err), tp.Shutdown(ctx), mp.Shutdown(ctx))
	}
	lp := sdklog.NewLoggerProvider(sdklog.WithProcessor(sdklog.NewBatchProcessor(logs)), sdklog.WithResource(res))

	otel.SetTracerProvider(tp)
	otel.SetMeterProvider(mp)
	otel.SetTextMapPropagator(propagation.NewCompositeTextMapPropagator(propagation.TraceContext{}, propagation.Baggage{}))

	logger := slog.New(fanout{local, otelslog.NewHandler(Scope, otelslog.WithLoggerProvider(lp))})
	shutdown := func(ctx context.Context) error {
		return errors.Join(tp.Shutdown(ctx), mp.Shutdown(ctx), lp.Shutdown(ctx))
	}
	return logger, shutdown, nil
}

// fanout reparte cada registro entre varios handlers.
type fanout []slog.Handler

func (f fanout) Enabled(ctx context.Context, l slog.Level) bool {
	for _, h := range f {
		if h.Enabled(ctx, l) {
			return true
		}
	}
	return false
}

func (f fanout) Handle(ctx context.Context, r slog.Record) error {
	var errs []error
	for _, h := range f {
		if h.Enabled(ctx, r.Level) {
			if err := h.Handle(ctx, r.Clone()); err != nil {
				errs = append(errs, err)
			}
		}
	}
	return errors.Join(errs...)
}

func (f fanout) WithAttrs(attrs []slog.Attr) slog.Handler {
	out := make(fanout, len(f))
	for i, h := range f {
		out[i] = h.WithAttrs(attrs)
	}
	return out
}

func (f fanout) WithGroup(name string) slog.Handler {
	out := make(fanout, len(f))
	for i, h := range f {
		out[i] = h.WithGroup(name)
	}
	return out
}
