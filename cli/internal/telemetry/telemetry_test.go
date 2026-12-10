package telemetry

import (
	"context"
	"io"
	"log/slog"
	"testing"
)

// Con OTLP configurado (daemon lanzado por Aspire) el arranque no puede
// fallar por el schema del resource.
func TestSetupWithOTLP(t *testing.T) {
	t.Setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://127.0.0.1:1")
	t.Setenv("OTEL_EXPORTER_OTLP_PROTOCOL", "http/protobuf")
	t.Setenv("OTEL_SERVICE_NAME", "forge-cli")
	log, shutdown, err := Setup(context.Background(), "test", io.Discard, slog.LevelInfo)
	if err != nil {
		t.Fatal(err)
	}
	log.Info("ok")
	ctx, cancel := context.WithCancel(context.Background())
	cancel() // no esperar al exportador inalcanzable
	_ = shutdown(ctx)
}
