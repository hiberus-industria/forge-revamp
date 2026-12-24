package tui

import (
	"bytes"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/activation"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
)

func render(t *testing.T, s Status) string {
	t.Helper()
	t.Setenv("NO_COLOR", "1")
	var b bytes.Buffer
	theme.Print(&b, RenderStatus(theme.New(false), s, time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)))
	return b.String()
}

func TestStatusSending(t *testing.T) {
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	out := render(t, Status{
		Server: "http://localhost:3000", LoggedIn: true, Name: "Ana", Email: "ana@forge.test",
		DeviceID: "dev-1", Running: true, Pending: 1234, LastPass: now.Add(-2 * time.Minute), LastSent: now.Add(-3 * time.Minute),
	})
	for _, want := range []string{"Ana · ana@forge.test", "✓ activa", "dev-1", "en marcha · última pasada hace 2 min", "✓ enviando", "1.234 usos", "hace 3 min"} {
		if !strings.Contains(out, want) {
			t.Errorf("falta %q en:\n%s", want, out)
		}
	}
	if strings.Contains(out, "\x1b[") {
		t.Error("con NO_COLOR no debe haber secuencias ANSI")
	}
}

func TestStatusDaemonStopped(t *testing.T) {
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	out := render(t, Status{LoggedIn: true, DeviceID: "d", LastPass: now.Add(-time.Hour)})
	if !strings.Contains(out, "parado · última pasada hace 1 h") {
		t.Errorf("daemon parado:\n%s", out)
	}
}

func TestStatusBlocked(t *testing.T) {
	expired := render(t, Status{LoggedIn: true, DeviceID: "d", Blocked: &queue.Blocked{Reason: queue.BlockedSessionExpired}})
	if !strings.Contains(expired, "caducada: ejecuta forge login") || !strings.Contains(expired, "lo pendiente se conserva") {
		t.Errorf("sesión caducada:\n%s", expired)
	}
	revoked := render(t, Status{LoggedIn: true, DeviceID: "d", Blocked: &queue.Blocked{Reason: queue.BlockedDeviceRevoked, Since: time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)}})
	if !strings.Contains(revoked, "dispositivo revocado") {
		t.Errorf("revocado:\n%s", revoked)
	}
	noAccess := render(t, Status{LoggedIn: true, DeviceID: "d", Blocked: &queue.Blocked{Reason: queue.BlockedNoAccess}})
	for _, want := range []string{"tu cuenta no tiene acceso a Forge", "pide el rol forge-user a quien gestiona Forge", "y después forge login"} {
		if !strings.Contains(noAccess, want) {
			t.Errorf("sin acceso: falta %q en:\n%s", want, noAccess)
		}
	}
	if strings.Contains(noAccess, "revocado") {
		t.Errorf("sin acceso no es un dispositivo revocado:\n%s", noAccess)
	}
	none := render(t, Status{})
	if !strings.Contains(none, "sin sesión") || !strings.Contains(none, "sin registrar") {
		t.Errorf("sin login:\n%s", none)
	}
}

func TestStatusCollectors(t *testing.T) {
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	out := render(t, Status{LoggedIn: true, DeviceID: "d", Collectors: []Collector{
		{Kind: "claude_code", Version: "2.1.340", Status: "ok"},
		{Kind: "opencode", Version: "2.5", Status: "paused", Since: now.Add(-3 * time.Hour)},
		{Kind: "copilot_cli", Version: "1.0.130", Status: "untested"},
	}})
	for _, want := range []string{"Claude Code", "✓ leyendo", "en pausa", "opencode 2.5: Forge aún no entiende esta versión",
		"se guarda en opencode", "Copilot CLI 1.0.130: versión no probada"} {
		if !strings.Contains(out, want) {
			t.Errorf("falta %q en:\n%s", want, out)
		}
	}
}

func TestStatusServer(t *testing.T) {
	if out := render(t, Status{LoggedIn: true, DeviceID: "d"}); strings.Contains(out, "Servidor") {
		t.Errorf("con el servidor por defecto no se enseña:\n%s", out)
	}
	out := render(t, Status{Server: "https://forge.example.com", LoggedIn: true, DeviceID: "d"})
	if !strings.Contains(out, "https://forge.example.com") || !strings.Contains(out, "✓ enviando") {
		t.Errorf("otro servidor:\n%s", out)
	}
	out = render(t, Status{Server: "https://b.example.com", SessionServer: "https://a.example.com", LoggedIn: true, DeviceID: "d"})
	for _, want := range []string{"https://b.example.com", "de otro servidor: ejecuta forge login", "https://a.example.com", "en espera de forge login"} {
		if !strings.Contains(out, want) {
			t.Errorf("falta %q en:\n%s", want, out)
		}
	}
}

// Tras actualizar, forge status cuenta lo que se ha configurado; y sin puerto, por qué no.
func TestStatusTellsTheActivation(t *testing.T) {
	out := render(t, Status{LoggedIn: true, DeviceID: "d", Activation: activation.Report{Port: "el puerto está ocupado", Tools: []activation.Tool{
		{Kind: "codex", State: activation.Applied, Restart: true, Files: []activation.File{{Path: longPath, Backup: longPath + ".forge-backup"}}},
	}}})
	contains(t, out, "Sin configurar", "el puerto está ocupado. Forge lo vuelve a intentar solo.")
	for _, l := range []string{longPath, "copia: " + longPath + ".forge-backup", "codex app-server daemon restart"} {
		if !line(out, l) {
			t.Errorf("%q no está en su línea:\n%s", l, out)
		}
	}
	lacks(t, render(t, Status{LoggedIn: true, DeviceID: "d"}), "Telemetría de las herramientas")
}
