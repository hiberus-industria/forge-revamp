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
	log, shutdown, err := Setup(context.Background(), "test", 47318, io.Discard, slog.LevelInfo)
	if err != nil {
		t.Fatal(err)
	}
	log.Info("ok")
	ctx, cancel := context.WithCancel(context.Background())
	cancel() // no esperar al exportador inalcanzable
	_ = shutdown(ctx)
}

// Una herramienta pasa a lo que lanza las variables que le puso Forge: con ellas, Forge no
// se envía su telemetría a sí mismo.
func TestNothingIsExportedToTheReceiver(t *testing.T) {
	const port = 47318
	for name, c := range map[string]struct {
		vars map[string]string
		want bool
	}{
		"nothing":           {nil, false},
		"Aspire":            {map[string]string{"OTEL_EXPORTER_OTLP_ENDPOINT": "http://localhost:21000"}, true},
		"another machine":   {map[string]string{"OTEL_EXPORTER_OTLP_ENDPOINT": "http://otel.example:47318"}, true},
		"receiver":          {map[string]string{"OTEL_EXPORTER_OTLP_ENDPOINT": "http://127.0.0.1:47318"}, false},
		"receiver, by name": {map[string]string{"OTEL_EXPORTER_OTLP_ENDPOINT": "http://LocalHost:47318/"}, false},
		"receiver, IPv6":    {map[string]string{"OTEL_EXPORTER_OTLP_ENDPOINT": "http://[::1]:47318"}, false},
		"only its logs":     {map[string]string{"OTEL_EXPORTER_OTLP_ENDPOINT": "http://localhost:21000", "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT": "http://127.0.0.1:47318/v1/logs"}, false},
		"only a signal":     {map[string]string{"OTEL_EXPORTER_OTLP_LOGS_ENDPOINT": "http://localhost:21000/v1/logs"}, false},
	} {
		for _, v := range endpointVars {
			t.Setenv(v, c.vars[v])
		}
		if got := Enabled(port); got != c.want {
			t.Errorf("%s: Enabled = %v", name, got)
		}
	}
}
