package tui

import (
	"bytes"
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/activation"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/setup"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
)

// runSetup son los pasos de forge setup y su final, sin terminal.
func runSetup(t *testing.T, deps SetupDeps) (string, SetupResult) {
	t.Helper()
	t.Setenv("NO_COLOR", "1")
	deps.ForgeHome = "/home/anon/forge"
	var out bytes.Buffer
	res, err := RunSetup(context.Background(), &out, deps)
	if err != nil {
		t.Fatalf("%v\n%s", err, out.String())
	}
	theme.Print(&out, RenderSetupEnd(theme.New(true), res, deps.Harnesses))
	return out.String(), res
}

func contains(t *testing.T, out string, want ...string) {
	t.Helper()
	for _, w := range want {
		if !strings.Contains(out, w) {
			t.Errorf("falta %q en:\n%s", w, out)
		}
	}
}

func lacks(t *testing.T, out string, not ...string) {
	t.Helper()
	for _, w := range not {
		if strings.Contains(out, w) {
			t.Errorf("sobra %q en:\n%s", w, out)
		}
	}
}

// line dice si s es una línea entera de out, salvo los espacios de alrededor.
func line(out, s string) bool {
	for l := range strings.Lines(out) {
		if strings.TrimSpace(l) == s {
			return true
		}
	}
	return false
}

func installed(context.Context) (string, error) { return "systemd --user", nil }

const longPath = "/home/anon/a/very/long/folder/that/does/not/fit/in/a/card/of/this/width/.claude/settings.json"

func TestSetupTellsWhatItDid(t *testing.T) {
	var order []string
	out, res := runSetup(t, SetupDeps{
		Harnesses: []setup.Harness{{Kind: "claude_code", Name: "Claude Code"}, {Kind: "codex", Name: "Codex"}},
		InstallService: func(ctx context.Context) (string, error) {
			order = append(order, "service")
			return installed(ctx)
		},
		Configure: func(context.Context) (activation.Report, error) {
			order = append(order, "tools")
			return activation.Report{Tools: []activation.Tool{
				{Kind: "claude_code", State: activation.Applied, Restart: true, Files: []activation.File{{Path: longPath, Backup: longPath + ".forge-backup"}}},
				{Kind: "codex", State: activation.Applied, Restart: true},
				{Kind: "opencode", State: activation.Waiting},
				{Kind: "copilot_cli", State: activation.OtherDestination, Where: "OTEL_EXPORTER_OTLP_ENDPOINT (entorno)"},
				{Kind: "copilot_vscode", State: activation.Managed, Where: "/etc/x"},
			}}, nil
		},
		RedmineKey: &setup.KeyOutcome{State: setup.KeySaved, Detail: "Guardada: ana.garcia (…4567)."},
	})
	if res.Failed || strings.Join(order, " ") != "service tools" {
		t.Fatalf("failed %v, order %v", res.Failed, order)
	}
	contains(t, out, "✓ Centro Forge", "Claude Code · Codex", "✓ Clave de Redmine", "ana.garcia (…4567)", "✓ Servicio", "systemd --user: Forge está en marcha",
		"⚠ Telemetría de las herramientas", "Listas: Claude Code, Codex.", "Está respondiendo", "a otro sitio", "OTEL_EXPORTER_OTLP_ENDPOINT (entorno)",
		"la configura tu empresa", "Cierra Claude Code y vuelve a abrirlo", "Listo")
	// Lo que se copia va entero en su línea.
	for _, l := range []string{longPath, "copia: " + longPath + ".forge-backup", "codex app-server daemon restart"} {
		if !line(out, l) {
			t.Errorf("%q no está en su línea:\n%s", l, out)
		}
	}
	// En WSL sin systemd no arranca solo, y ahí setup acaba diciendo cuándo lo hace.
	lacks(t, out, "arranca solo", "Remote-SSH", "opencode run")
}

func TestSetupTellsWhatForgeDoesNotCount(t *testing.T) {
	out, _ := runSetup(t, SetupDeps{
		Harnesses:      []setup.Harness{{Kind: "opencode", Name: "opencode"}, {Kind: "copilot_vscode", Name: "Copilot en VS Code"}},
		InstallService: installed,
		Configure:      func(context.Context) (activation.Report, error) { return activation.Report{}, nil },
	})
	contains(t, out, "Remote-SSH")
	if !line(out, "opencode run, si no has abierto opencode desde este setup o el arranque.") {
		t.Errorf("opencode run no está en una sola línea:\n%s", out)
	}
}

// Sin puerto no se configura ninguna: su uso iría a un sitio donde no escucha nadie.
func TestSetupDoesNotConfigureWithoutThePort(t *testing.T) {
	never := func(context.Context) (activation.Report, error) {
		t.Error("tools configured")
		return activation.Report{}, nil
	}
	out, res := runSetup(t, SetupDeps{
		Configure: never,
		InstallService: func(context.Context) (string, error) {
			return "systemd --user", &service.ReceiverError{Err: service.ErrPortBusy}
		},
	})
	if res.Failed { // el daemon sí está
		t.Errorf("failed:\n%s", out)
	}
	contains(t, out, "⚠ Servicio", "Forge no puede recibir telemetría en este equipo: otro programa", "Sin configurar: antes tiene que atender el puerto")
	lacks(t, out, "doctor --fix") // no libera un puerto ocupado

	out, res = runSetup(t, SetupDeps{
		Configure:      never,
		InstallService: func(context.Context) (string, error) { return "", errors.New("systemctl: not found") },
	})
	if !res.Failed {
		t.Errorf("not failed:\n%s", out)
	}
	contains(t, out, "Ninguna detectada", "✗ Servicio", "systemctl: not found", "antes tiene que funcionar el servicio", "forge doctor dice qué falta")
}

// Quien dice que no sabe si Forge sigue contando su uso, y con qué.
func TestSetupWithoutPermissionToConfigure(t *testing.T) {
	is := func(c activation.Counting) func() activation.Counting {
		return func() activation.Counting { return c }
	}
	const nobody, before, already = "Forge no cuenta su uso", "Forge sigue leyendo su uso como hasta ahora", "sigue contando las que ya estaban configuradas"
	for c, want := range map[activation.Counting]string{activation.Nobody: nobody, activation.Collectors: before, activation.Tools: already} {
		out, res := runSetup(t, SetupDeps{InstallService: installed, Counting: is(c)})
		if res.Failed {
			t.Errorf("failed:\n%s", out)
		}
		contains(t, strings.Join(strings.Fields(out), " "), "✓ Servicio", want)
		for _, other := range []string{nobody, before, already} {
			if other != want {
				lacks(t, strings.Join(strings.Fields(out), " "), other)
			}
		}
		if c != activation.Tools {
			contains(t, out, "Sin configurar, como has pedido", "Para configurarlas: forge doctor --fix.")
		}
	}

	// Tampoco se le dice que Forge lo intentará solo.
	out, _ := runSetup(t, SetupDeps{Counting: is(activation.Nobody), InstallService: func(context.Context) (string, error) {
		return "systemd --user", &service.ReceiverError{Err: service.ErrPortBusy}
	}})
	contains(t, out, "⚠ Servicio", "Sin configurar, como has pedido")
	lacks(t, out, "lo vuelve a intentar")
}

// Donde aún leían los recolectores lo hace el daemon: si tarda, se dice, y no es un fallo.
func TestSetupThatTheDaemonFinishes(t *testing.T) {
	out, res := runSetup(t, SetupDeps{InstallService: installed, Configure: func(context.Context) (activation.Report, error) {
		return activation.Report{InBackground: true}, nil
	}})
	if res.Failed {
		t.Errorf("failed:\n%s", out)
	}
	contains(t, strings.Join(strings.Fields(out), " "), "⚠ Telemetría de las herramientas Ninguna lista todavía.", "las configura solo en unos minutos", "forge status")
}

// Lo que hay que escribir a mano se enseña tal cual, sin partir ni sangrar sus líneas.
func TestManualConfigurationCanBeCopied(t *testing.T) {
	const write = "[otel]\nexporter = { otlp-http = { endpoint = \"http://127.0.0.1:47318/v1/logs\", protocol = \"json\" } } # una línea larga de verdad\n"
	report := activation.Report{Tools: []activation.Tool{
		{Kind: "codex", State: activation.ByHand, Fixes: []activation.Fix{{Help: "Escribe [otel] como una tabla y ejecuta forge doctor --fix", Write: write}}},
		{Kind: "opencode", State: activation.Failed, Error: "exit status 1"},
	}}
	out, res := runSetup(t, SetupDeps{InstallService: installed, Configure: func(context.Context) (activation.Report, error) { return report, nil }})
	contains(t, out, "\n"+write, "Escribe [otel] como una tabla y ejecuta forge doctor --fix.", "Ninguna lista todavía", "exit status 1")
	if !res.Failed {
		t.Error("a tool that fails is a failure")
	}
	report.Tools = report.Tools[:1]
	if _, res := runSetup(t, SetupDeps{InstallService: installed, Configure: func(context.Context) (activation.Report, error) { return report, nil }}); res.Failed {
		t.Error("a file to fix by hand is not a failure")
	}
}

func TestSetupWithPendingRedmineKeyDoesNotSendToDoctor(t *testing.T) {
	out, res := runSetup(t, SetupDeps{
		InstallService: installed,
		Configure:      func(context.Context) (activation.Report, error) { return activation.Report{}, nil },
		RedmineKey:     &setup.KeyOutcome{State: setup.KeyPending, Detail: "Pendiente: ejecuta forge setup cuando la tengas."},
	})
	if res.Failed {
		t.Fatal(out)
	}
	contains(t, out, "⚠ Clave de Redmine", "Pendiente: ejecuta forge setup")
	lacks(t, out, "forge doctor --fix")
}
