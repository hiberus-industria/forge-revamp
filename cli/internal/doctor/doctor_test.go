package doctor_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/credentials"
	"github.com/hiberus-industria/forge/cli/internal/doctor"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

var now = time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)

// harness es un recolector falso con comprobaciones y configuración propias.
type harness struct {
	kind       string
	det        harnesscfg.Detection
	tested     collect.VersionRange
	configured bool
}

func (h *harness) Kind() string                            { return h.kind }
func (h *harness) Detect(collect.Env) harnesscfg.Detection { return h.det }
func (h *harness) Tested() collect.VersionRange            { return h.tested }
func (h *harness) Activity(collect.Env, time.Time) bool    { return false }
func (h *harness) Targets(collect.Env) []string            { return []string{"settings"} }
func (h *harness) Collect(context.Context, collect.Env, collect.Cursor, time.Time) (collect.Batch, collect.Cursor, error) {
	return collect.Batch{}, collect.Cursor{}, nil
}

func (h *harness) Configure(collect.Env) ([]string, error) {
	if h.configured {
		return nil, nil
	}
	h.configured = true
	return []string{"/home/anon/settings.json"}, nil
}

func (h *harness) Diagnose(context.Context, collect.Env) []harnesscfg.Finding {
	if h.configured {
		return []harnesscfg.Finding{{ID: h.kind + ".config", Status: harnesscfg.CheckOK}}
	}
	return []harnesscfg.Finding{{ID: h.kind + ".config", Status: harnesscfg.CheckFail, Code: "settings_missing",
		Detail: "falta en /home/anon/settings.json", Fixable: true}}
}

func openDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := statedb.Open(context.Background(), filepath.Join(t.TempDir(), "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

// healthy son unas dependencias en las que todo está bien.
func healthy(_ *testing.T, db *sql.DB, reg collect.Registry) doctor.Deps {
	return doctor.Deps{
		Version: "0.3.0", Registry: reg, DB: db, DeviceID: "dev-1", MinCLIVersion: "0.2.0",
		Service: func(context.Context) (service.Status, error) {
			return service.Status{Mechanism: "systemd --user", Installed: true, Running: true}, nil
		},
		Session: func() (credentials.Credentials, error) {
			return credentials.Credentials{Name: "Ana", Email: "ana@example.com"}, nil
		},
		Server: "https://forge.example", Ping: func(context.Context) error { return nil },
		Source: doctor.SourceCommand, Now: func() time.Time { return now },
	}
}

func byID(r doctor.Report) map[string]harnesscfg.Finding {
	out := map[string]harnesscfg.Finding{}
	for _, c := range r.Checks {
		out[c.ID] = c
	}
	return out
}

func TestAllHealthy(t *testing.T) {
	db := openDB(t)
	h := &harness{kind: "h", det: harnesscfg.Detection{Installed: true, Version: "1.2.0"}, tested: collect.VersionRange{Min: "1.0.0", Max: "1.5.0"}, configured: true}
	r := doctor.Run(context.Background(), healthy(t, db, collect.Registry{h}))
	if r.Worst() != harnesscfg.CheckOK {
		t.Fatalf("worst = %s, checks = %+v", r.Worst(), r.Checks)
	}
	for _, id := range []string{"forge.service", "forge.session", "forge.server", "forge.version", "forge.queue", "collector.h", "h.config"} {
		if _, ok := byID(r)[id]; !ok {
			t.Errorf("missing check %s", id)
		}
	}
	if hb := r.Heartbeat(); len(hb.Checks) != 0 || hb.CLIVersion != "0.3.0" || hb.Source != doctor.SourceCommand {
		t.Fatalf("heartbeat = %+v", hb)
	}
}

func TestServiceStoppedIsAFixableFailure(t *testing.T) {
	db := openDB(t)
	d := healthy(t, db, nil)
	for _, tc := range []struct {
		st   service.Status
		code string
	}{
		{service.Status{Mechanism: "systemd --user", Installed: true}, "daemon_not_running"},
		{service.Status{Mechanism: "systemd --user", Running: true}, "service_not_installed"},
		{service.Status{Mechanism: "Run", Installed: true, Running: true, Problems: []string{"otra ruta"}}, "service_problem"},
	} {
		d.Service = func(context.Context) (service.Status, error) { return tc.st, nil }
		f := byID(doctor.Run(context.Background(), d))["forge.service"]
		if f.Status != harnesscfg.CheckFail || f.Code != tc.code || !f.Fixable {
			t.Errorf("%+v → %+v", tc.st, f)
		}
	}
}

func TestSessionProblems(t *testing.T) {
	ctx := context.Background()
	db := openDB(t)
	other := healthy(t, db, nil)
	other.Server = "https://b"
	other.Session = func() (credentials.Credentials, error) {
		return credentials.Credentials{ServerURL: "https://a"}, nil
	}
	if f := byID(doctor.Run(ctx, other))["forge.session"]; f.Status != harnesscfg.CheckFail || f.Code != "session_other_server" || f.Fix != "forge login" {
		t.Fatalf("other server = %+v", f)
	}
	d := healthy(t, db, nil)
	d.Session = func() (credentials.Credentials, error) { return credentials.Credentials{}, credentials.ErrNotLoggedIn }
	if f := byID(doctor.Run(ctx, d))["forge.session"]; f.Code != "not_logged_in" || f.Fix != "forge login" {
		t.Fatalf("not logged in = %+v", f)
	}
	d = healthy(t, db, nil)
	if err := queue.Block(ctx, db, queue.BlockedSessionExpired, errors.New("invalid_grant"), now); err != nil {
		t.Fatal(err)
	}
	if f := byID(doctor.Run(ctx, d))["forge.session"]; f.Code != "session_expired" {
		t.Fatalf("expired = %+v", f)
	}
	if err := queue.Block(ctx, db, queue.BlockedDeviceRevoked, errors.New("403"), now); err != nil {
		t.Fatal(err)
	}
	if f := byID(doctor.Run(ctx, d))["forge.session"]; f.Code != "device_revoked" {
		t.Fatalf("revoked = %+v", f)
	}
	if err := queue.Block(ctx, db, queue.BlockedNoAccess, errors.New("403"), now); err != nil {
		t.Fatal(err)
	}
	if f := byID(doctor.Run(ctx, d))["forge.session"]; f.Code != "no_access" || !strings.Contains(f.Detail, "pide el rol forge-user") {
		t.Fatalf("no access = %+v", f)
	}
}

func TestServerAndVersion(t *testing.T) {
	db := openDB(t)
	d := healthy(t, db, nil)
	d.Ping = func(context.Context) error { return errors.New("dial tcp: timeout") }
	d.MinCLIVersion = "0.4.0"
	got := byID(doctor.Run(context.Background(), d))
	if f := got["forge.server"]; f.Status != harnesscfg.CheckWarn || f.Code != "server_unreachable" {
		t.Fatalf("server = %+v", f)
	}
	if f := got["forge.version"]; f.Status != harnesscfg.CheckFail || f.Code != "cli_outdated" || f.Fix != "forge update" {
		t.Fatalf("version = %+v", f)
	}
	// Desarrollo: nunca desactualizado. El daemon no hace ping.
	d.Version, d.Ping = "dev", nil
	got = byID(doctor.Run(context.Background(), d))
	if f := got["forge.version"]; f.Status != harnesscfg.CheckOK {
		t.Fatalf("dev version = %+v", f)
	}
	if _, ok := got["forge.server"]; ok {
		t.Fatal("without Ping there is no server check")
	}
}

func TestCollectorStates(t *testing.T) {
	ctx := context.Background()
	db := openDB(t)
	tested := collect.VersionRange{Min: "1.0.0", Max: "1.5.0"}
	paused := &harness{kind: "paused", det: harnesscfg.Detection{Installed: true, Version: "1.6.0"}, tested: tested, configured: true}
	newer := &harness{kind: "newer", det: harnesscfg.Detection{Installed: true, Version: "1.6.0"}, tested: tested, configured: true}
	older := &harness{kind: "older", det: harnesscfg.Detection{Installed: true, Version: "0.9.0"}, tested: tested, configured: true}
	bad := &harness{kind: "bad", det: harnesscfg.Detection{Installed: true, Version: "1.1.0"}, tested: tested, configured: true}
	absent := &harness{kind: "absent", tested: tested, configured: true}
	for _, st := range []collect.State{
		{Kind: "paused", Detected: true, HarnessVersion: "1.6.0", Status: collect.StatusPaused, Reason: collect.ReasonFormat, StatusSince: now, CreatedAt: now},
		{Kind: "bad", Detected: true, Status: collect.StatusOK, StatusSince: now, CreatedAt: now, Malformed: map[string]int64{"negative_tokens": 3}},
	} {
		if err := collect.SaveState(ctx, db, st); err != nil {
			t.Fatal(err)
		}
	}
	got := byID(doctor.Run(ctx, healthy(t, db, collect.Registry{paused, newer, older, bad, absent})))
	want := map[string]struct{ status, code string }{
		"collector.paused": {harnesscfg.CheckFail, "paused_format_unrecognized"},
		"collector.newer":  {harnesscfg.CheckWarn, "untested_version"},
		"collector.older":  {harnesscfg.CheckWarn, "older_version"},
		"collector.bad":    {harnesscfg.CheckWarn, "malformed_records"},
		"collector.absent": {harnesscfg.CheckOK, ""},
	}
	for id, w := range want {
		if f := got[id]; f.Status != w.status || f.Code != w.code {
			t.Errorf("%s = %+v, want %s/%s", id, f, w.status, w.code)
		}
	}
	if d := got["collector.paused"].Detail; !strings.Contains(d, "En pausa") || !strings.Contains(d, "formato no reconocido") {
		t.Errorf("paused detail = %q", d)
	}
	if d := got["collector.bad"].Detail; !strings.Contains(d, "negative_tokens: 3") {
		t.Errorf("malformed detail = %q", d)
	}
}

func TestFixReappliesHarnessConfigAndService(t *testing.T) {
	ctx := context.Background()
	db := openDB(t)
	h := &harness{kind: "h", det: harnesscfg.Detection{Installed: true}}
	d := healthy(t, db, collect.Registry{h})
	d.Service = func(context.Context) (service.Status, error) {
		return service.Status{Mechanism: "systemd --user", Installed: true}, nil
	}
	r := doctor.Run(ctx, d)
	if !r.Fixable() || r.Worst() != harnesscfg.CheckFail {
		t.Fatalf("report = %+v", r.Checks)
	}
	installed := false
	res, err := doctor.Fix(ctx, d, r, func(context.Context) error { installed = true; return nil })
	if err != nil || !installed || !res.Service || len(res.Changed) != 1 {
		t.Fatalf("fix = %+v err=%v installed=%v", res, err, installed)
	}
	if f := byID(doctor.Run(ctx, d))["h.config"]; f.Status != harnesscfg.CheckOK {
		t.Fatalf("after fix = %+v", f)
	}
}

// Lo que falla al reinstalar lo lee la persona: va en español de principio a fin.
func TestFixSaysInSpanishWhyTheServiceFailed(t *testing.T) {
	ctx := context.Background()
	d := healthy(t, openDB(t), collect.Registry{})
	d.Service = func(context.Context) (service.Status, error) {
		return service.Status{Mechanism: "systemd --user", Installed: true}, nil
	}
	busy := errors.New("otro programa usa el puerto de telemetría")
	_, err := doctor.Fix(ctx, d, doctor.Run(ctx, d), func(context.Context) error { return busy })
	if !errors.Is(err, busy) || err.Error() != "servicio: otro programa usa el puerto de telemetría" {
		t.Fatalf("fix error = %v", err)
	}
}

func TestHeartbeatCarriesOnlyIDsStatusesAndCodes(t *testing.T) {
	ctx := context.Background()
	db := openDB(t)
	d := healthy(t, db, collect.Registry{&harness{kind: "h", det: harnesscfg.Detection{Installed: true}}})
	d.Session = func() (credentials.Credentials, error) { return credentials.Credentials{}, credentials.ErrNotLoggedIn }
	r := doctor.Run(ctx, d)
	if err := doctor.Save(ctx, db, r); err != nil {
		t.Fatal(err)
	}
	got, at, err := doctor.Load(ctx, db)
	if err != nil || !at.Equal(now) {
		t.Fatalf("load at=%v err=%v", at, err)
	}
	raw, _ := json.Marshal(got)
	s := string(raw)
	for _, leak := range []string{"/home/anon", "ana@example.com", "falta en"} {
		if strings.Contains(s, leak) {
			t.Errorf("heartbeat leaks %q: %s", leak, s)
		}
	}
	checks, _ := got["checks"].([]any)
	if len(checks) != 2 { // forge.session y h.config
		t.Fatalf("checks = %s", s)
	}
	// Sin informe guardado: null en el heartbeat.
	if got, _, err := doctor.Load(ctx, openDB(t)); got != nil || err != nil {
		t.Fatalf("empty load = %v err=%v", got, err)
	}
}
