package tui

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/claudecode"
	"github.com/hiberus-industria/forge/cli/internal/device"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/setup"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
)

type acceptAll struct{}

func (acceptAll) Ingest(_ context.Context, events []json.RawMessage) (api.IngestResult, error) {
	return api.IngestResult{Accepted: len(events), Rejected: []api.RejectedEvent{}}, nil
}

func TestPlainSetupWaitsForTheDaemonBackfill(t *testing.T) {
	t.Setenv("NO_COLOR", "1")
	ctx := context.Background()
	db, err := statedb.Open(ctx, filepath.Join(t.TempDir(), "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := device.Save(ctx, db, device.Registration{ID: "dev-1"}); err != nil {
		t.Fatal(err)
	}
	w, err := setup.NewWatcher(ctx, db, "last_pass", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	// El «daemon»: al instalar el servicio lee 3 usos de opencode, los envía
	// y marca la pasada.
	daemonPass := func() {
		id, _ := event.ID("opencode", "1")
		cost := 1.5
		e := event.UsageEvent{Schema: event.SchemaVersion, EventID: id, OccurredAt: time.Now().UTC(), DeviceID: "d",
			Tool: event.Tool{Kind: "opencode"}, ParserRev: 1, Session: event.Session{ExternalID: "s"},
			Provider: event.Provider{Raw: "litellm"}, Model: event.Model{Raw: "m"}, Speed: "standard",
			Reported: event.Reported{CostUSD: &cost}}
		q := queue.New(db)
		if _, err := q.Enqueue(ctx, []event.UsageEvent{e}); err != nil {
			t.Error(err)
		}
		if _, err := queue.NewSender(db, q, acceptAll{}).Flush(ctx); err != nil {
			t.Error(err)
		}
		if err := statedb.Set(ctx, db, "last_pass", time.Now().UTC().Format(time.RFC3339)); err != nil {
			t.Error(err)
		}
	}
	var out bytes.Buffer
	res, err := RunSetup(ctx, &out, SetupDeps{
		ForgeHome: "/home/anon/forge",
		Harnesses: []setup.Harness{{Kind: "opencode", Name: "opencode", Version: "2.4.3", Installed: true}},
		Configure: func() ([]string, error) { return []string{"/home/anon/.config/Code/User/settings.json"}, nil },
		InstallService: func(context.Context) (string, error) {
			go func() { time.Sleep(20 * time.Millisecond); daemonPass() }()
			return "systemd --user", nil
		},
		Watcher: w, Timeout: 5 * time.Second, Poll: 10 * time.Millisecond,
		RedmineKey: &setup.KeyOutcome{State: setup.KeySaved, Detail: "Guardada: ana.garcia (…4567)."},
	})
	if err != nil || res.Failed {
		t.Fatalf("res=%+v err=%v\n%s", res, err, out.String())
	}
	got := out.String()
	// En WSL sin systemd no arranca solo, y ahí setup acaba diciendo cuándo lo hace.
	if strings.Contains(got, "arranca solo") {
		t.Errorf("no vale en todos los equipos:\n%s", got)
	}
	for _, want := range []string{"✓ Centro Forge", "opencode 2.4.3", "settings.json", "✓ Servicio", "systemd --user: Forge está en marcha",
		"✓ Uso del mes", "1 uso enviado desde el día 1", "1,50 $ según el harness", "Listo",
		"✓ Clave de Redmine", "ana.garcia (…4567)"} {
		if !strings.Contains(got, want) {
			t.Errorf("falta %q en:\n%s", want, got)
		}
	}
}

func TestBlockedTextSaysWhatToDo(t *testing.T) {
	for reason, want := range map[string]string{
		queue.BlockedSessionExpired: "Envío parado: sesión caducada. Ejecuta forge login.",
		queue.BlockedDeviceRevoked:  "Envío parado: dispositivo revocado. Ejecuta forge login.",
		queue.BlockedNoAccess:       "Envío parado. Tu cuenta no tiene acceso a Forge: pide el rol forge-user a quien gestiona Forge y después ejecuta forge login.",
	} {
		if got := blockedText(reason); got != want {
			t.Errorf("%s: %q, want %q", reason, got, want)
		}
	}
}

func TestPlainSetupWithoutServiceSkipsTheBackfill(t *testing.T) {
	t.Setenv("NO_COLOR", "1")
	var out bytes.Buffer
	res, err := RunSetup(context.Background(), &out, SetupDeps{
		ForgeHome:      "/home/anon/forge",
		InstallService: func(context.Context) (string, error) { return "", errors.New("systemctl: not found") },
	})
	if err != nil || !res.Failed {
		t.Fatalf("res=%+v err=%v", res, err)
	}
	for _, want := range []string{"Ninguno detectado", "Sin aplicar", "✗ Servicio", "systemctl: not found", "forge doctor --fix"} {
		if !strings.Contains(out.String(), want) {
			t.Errorf("falta %q en:\n%s", want, out.String())
		}
	}
}

// Unos settings que Forge no puede cambiar los arregla la persona: se le dice cómo, en
// español, y setup sigue.
func TestConfigStepSaysWhatToFixByHand(t *testing.T) {
	home := t.TempDir()
	settings := filepath.Join(home, ".claude", "settings.json")
	if err := os.MkdirAll(filepath.Dir(settings), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(settings, []byte("{\n  // mío\n}"), 0o600); err != nil {
		t.Fatal(err)
	}
	reg := collect.Registry{&claudecode.Collector{}}
	_, err := setup.Configure(reg, collect.Env{UserHome: home, ForgeHome: filepath.Join(home, "forge"), GOOS: "linux", Getenv: func(string) string { return "" }})
	const changed = "Cambiado (con copia .forge-backup): /x"
	help := "Quita los comentarios y las comas finales de " + settings + " (con ellos, Claude Code lo ignora entero) y ejecuta forge doctor --fix."
	if s := configStep(setupStep{}, []string{"/x"}, err); s.state != stepWarn || s.detail != changed+"\n"+help {
		t.Errorf("by hand: %+v", s)
	}
	if s := configStep(setupStep{}, nil, errors.Join(err, errors.New("disk full"))); s.state != stepFailed || s.detail != help+"\ndisk full" {
		t.Errorf("by hand and something else: %+v", s)
	}
	steps := newSetupModel(context.Background(), theme.Theme{}, SetupDeps{}).steps
	steps[stepHarnesses].state, steps[stepConfig].state = stepDone, stepWarn
	if s := setupSummary(theme.Theme{}, setup.Progress{}, steps); strings.Contains(s, "forge doctor --fix lo arregla") {
		t.Errorf("doctor --fix does not edit that file:\n%s", s)
	}
}

// Sin receptor el daemon sí corre: se dice, y setup sigue.
func TestPlainSetupGoesOnWithoutTheReceiver(t *testing.T) {
	t.Setenv("NO_COLOR", "1")
	ctx := context.Background()
	db, err := statedb.Open(ctx, filepath.Join(t.TempDir(), "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	w, err := setup.NewWatcher(ctx, db, "last_pass", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	res, err := RunSetup(ctx, &out, SetupDeps{
		ForgeHome: "/home/anon/forge",
		Harnesses: []setup.Harness{{Kind: "opencode", Name: "opencode", Installed: true}},
		Configure: func() ([]string, error) { return nil, nil },
		InstallService: func(context.Context) (string, error) {
			return "systemd --user", errors.Join(&service.ReceiverError{Err: service.ErrPortBusy}, statedb.Set(ctx, db, "last_pass", time.Now().UTC().Format(time.RFC3339)))
		},
		Watcher: w, Timeout: 5 * time.Second, Poll: 10 * time.Millisecond,
	})
	if err != nil || res.Failed {
		t.Fatalf("res=%+v err=%v\n%s", res, err, out.String())
	}
	for _, want := range []string{"Forge no puede recibir telemetría en este equipo: otro programa", "✓ Uso del mes"} {
		if !strings.Contains(out.String(), want) {
			t.Errorf("falta %q en:\n%s", want, out.String())
		}
	}
	if strings.Contains(out.String(), "doctor --fix") {
		t.Errorf("doctor no libera un puerto ocupado:\n%s", out.String())
	}
}

func TestPlainSetupWithPendingRedmineKeyDoesNotSendToDoctor(t *testing.T) {
	t.Setenv("NO_COLOR", "1")
	ctx := context.Background()
	db, err := statedb.Open(ctx, filepath.Join(t.TempDir(), "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	w, err := setup.NewWatcher(ctx, db, "last_pass", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	res, err := RunSetup(ctx, &out, SetupDeps{
		ForgeHome: "/home/anon/forge",
		Harnesses: []setup.Harness{{Kind: "opencode", Name: "opencode", Installed: true}},
		Configure: func() ([]string, error) { return nil, nil },
		InstallService: func(context.Context) (string, error) {
			return "systemd --user", statedb.Set(ctx, db, "last_pass", time.Now().UTC().Format(time.RFC3339))
		},
		Watcher: w, Timeout: 5 * time.Second, Poll: 10 * time.Millisecond,
		RedmineKey: &setup.KeyOutcome{State: setup.KeyPending, Detail: "Pendiente: ejecuta forge setup cuando la tengas."},
	})
	if err != nil || res.Failed {
		t.Fatalf("res=%+v err=%v\n%s", res, err, out.String())
	}
	got := out.String()
	if !strings.Contains(got, "⚠ Clave de Redmine") || !strings.Contains(got, "Pendiente: ejecuta forge setup") {
		t.Errorf("falta la clave pendiente en:\n%s", got)
	}
	if strings.Contains(got, "forge doctor te dice") {
		t.Errorf("la clave pendiente no es cosa de doctor:\n%s", got)
	}
}
