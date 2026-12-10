package copilotvscode_test

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/copilotvscode"
)

// doctorSetup es un equipo Linux temporal: home, ~/forge, configuración de
// VS Code en XDG_CONFIG_HOME y un workspaceStorage propio.
type doctorSetup struct {
	t       *testing.T
	home    string
	storage string
	env     collect.Env
	c       *copilotvscode.Collector
	now     time.Time
}

func newDoctorSetup(t *testing.T, distro string) *doctorSetup {
	t.Helper()
	home := t.TempDir()
	d := &doctorSetup{t: t, home: home, storage: filepath.Join(home, "storage"), now: time.Now()}
	vars := map[string]string{"XDG_CONFIG_HOME": filepath.Join(home, ".config"), "WSL_DISTRO_NAME": distro}
	d.env = collect.Env{
		UserHome: home, ForgeHome: filepath.Join(home, "forge"), ForgeExe: "/home/anon/.local/bin/forge",
		GOOS: "linux", Getenv: func(k string) string { return vars[k] },
	}
	d.c = copilotvscode.New()
	d.c.Now = func() time.Time { return d.now }
	d.c.StorageRoots = func(collect.Env) []string { return []string{d.storage} }
	return d
}

func (d *doctorSetup) userDir() string { return filepath.Join(d.home, ".config", "Code", "User") }

func (d *doctorSetup) file(p, content string, mtime time.Time) {
	d.t.Helper()
	must(d.t, os.MkdirAll(filepath.Dir(p), 0o755))
	must(d.t, os.WriteFile(p, []byte(content), 0o644))
	must(d.t, os.Chtimes(p, mtime, mtime))
}

func (d *doctorSetup) findings() map[string]collect.Finding {
	d.t.Helper()
	out := map[string]collect.Finding{}
	for _, f := range d.c.Diagnose(context.Background(), d.env) {
		if _, dup := out[f.ID]; dup {
			d.t.Fatalf("duplicate finding %s", f.ID)
		}
		out[f.ID] = f
	}
	return out
}

func TestDoctorWithoutVSCodeSaysNothing(t *testing.T) {
	d := newDoctorSetup(t, "")
	if f := d.c.Diagnose(context.Background(), d.env); len(f) != 0 {
		t.Fatalf("findings = %+v", f)
	}
	if got := d.c.Targets(d.env); len(got) != 0 {
		t.Fatalf("targets = %v", got)
	}
	changed, err := d.c.Configure(d.env)
	if err != nil || len(changed) != 0 {
		t.Fatalf("configure changed=%v err=%v", changed, err)
	}
}

func TestDoctorDetectsSettingsAndFixReappliesThem(t *testing.T) {
	d := newDoctorSetup(t, "")
	d.file(filepath.Join(d.userDir(), "settings.json"), `{"editor.fontSize": 14}`, d.now)

	f := d.findings()["vscode.settings"]
	if f.Status != collect.CheckFail || f.Code != "settings_missing" || !f.Fixable {
		t.Fatalf("before fix = %+v", f)
	}
	if len(d.c.Targets(d.env)) != 1 {
		t.Fatalf("targets = %v", d.c.Targets(d.env))
	}
	changed, err := d.c.Configure(d.env)
	if err != nil || len(changed) != 1 {
		t.Fatalf("configure changed=%v err=%v", changed, err)
	}
	got := d.findings()
	if got["vscode.settings"].Status != collect.CheckOK {
		t.Fatalf("after fix = %+v", got["vscode.settings"])
	}
	// Sin sesiones de chat todavía, el fichero que falta no es un fallo.
	if got["vscode.telemetry_file"].Status != collect.CheckOK {
		t.Fatalf("telemetry file = %+v", got["vscode.telemetry_file"])
	}
	// Idempotente.
	if changed, err := d.c.Configure(d.env); err != nil || len(changed) != 0 {
		t.Fatalf("second configure changed=%v err=%v", changed, err)
	}
	// Una clave que la persona cambió vuelve a ser un fallo reparable.
	d.file(filepath.Join(d.userDir(), "settings.json"), `{"github.copilot.chat.otel.enabled": false,
		"github.copilot.chat.otel.exporterType": "file",
		"github.copilot.chat.otel.outfile": "`+copilotvscode.File(d.env.ForgeHome)+`",
		"github.copilot.chat.otel.captureContent": false}`, d.now)
	if f := d.findings()["vscode.settings"]; f.Code != "settings_different" || !f.Fixable {
		t.Fatalf("changed key = %+v", f)
	}
}

func TestDoctorWarnsAboutAgentHost(t *testing.T) {
	d := newDoctorSetup(t, "")
	d.file(filepath.Join(d.userDir(), "settings.json"), `{"chat.agentHost.otel.enabled": true}`, d.now)
	_, err := d.c.Configure(d.env)
	must(t, err)
	f := d.findings()["vscode.agent_host"]
	if f.Status != collect.CheckWarn || f.Code != "agent_host_enabled" || f.Fixable {
		t.Fatalf("agent host = %+v", f)
	}
}

func TestDoctorChecksTheTelemetryFileAgainstChatSessions(t *testing.T) {
	d := newDoctorSetup(t, "")
	d.file(filepath.Join(d.userDir(), "settings.json"), `{}`, d.now)
	_, err := d.c.Configure(d.env)
	must(t, err)
	session := filepath.Join(d.storage, "abc", "chatSessions", "s1.jsonl")
	d.file(session, "{}", d.now.Add(-time.Hour))

	if f := d.findings()["vscode.telemetry_file"]; f.Status != collect.CheckFail || f.Code != "telemetry_missing" {
		t.Fatalf("missing file = %+v", f)
	}
	out := copilotvscode.File(d.env.ForgeHome)
	d.file(out, "", d.now.Add(-2*time.Hour))
	if f := d.findings()["vscode.telemetry_file"]; f.Status != collect.CheckWarn || f.Code != "telemetry_stale" {
		t.Fatalf("stale file = %+v", f)
	}
	must(t, os.Chtimes(out, d.now, d.now))
	if f := d.findings()["vscode.telemetry_file"]; f.Status != collect.CheckOK {
		t.Fatalf("fresh file = %+v", f)
	}
	// Más de 200 MB: aviso (fichero disperso, no ocupa disco).
	must(t, os.Truncate(out, copilotvscode.MaxFileSize+1))
	if f := d.findings()["vscode.telemetry_size"]; f.Status != collect.CheckWarn || f.Code != "telemetry_too_large" {
		t.Fatalf("size = %+v", f)
	}
}

func TestDoctorWarnsAboutRecentSSHRemoteWorkspaces(t *testing.T) {
	d := newDoctorSetup(t, "")
	d.file(filepath.Join(d.userDir(), "settings.json"), `{}`, d.now)
	ws := func(name, folder string, chatAt time.Time) {
		d.file(filepath.Join(d.storage, name, "workspace.json"), `{"folder":"`+folder+`"}`, chatAt)
		d.file(filepath.Join(d.storage, name, "chatSessions", "x.jsonl"), "{}", chatAt)
	}
	ws("local", "file:///home/anon/repo", d.now)
	ws("wsl", "vscode-remote://wsl%2Bubuntu/home/anon/repo", d.now)
	ws("old", "vscode-remote://ssh-remote%2Bbox/srv/old", d.now.Add(-60*24*time.Hour))
	if _, ok := d.findings()["vscode.ssh_remote"]; ok {
		t.Fatal("no recent ssh-remote workspace should not warn")
	}
	ws("ssh", "vscode-remote://ssh-remote%2Bbox/srv/app", d.now)
	if f := d.findings()["vscode.ssh_remote"]; f.Status != collect.CheckWarn || f.Code != "ssh_remote_workspaces" {
		t.Fatalf("ssh remote = %+v", f)
	}
}

func TestDoctorInWSLChecksServerEnvSetup(t *testing.T) {
	d := newDoctorSetup(t, "Ubuntu")
	must(t, os.MkdirAll(filepath.Join(d.home, ".vscode-server"), 0o755))
	if f := d.findings()["vscode.server_env"]; f.Status != collect.CheckFail || f.Code != "server_env_missing" || !f.Fixable {
		t.Fatalf("before fix = %+v", f)
	}
	changed, err := d.c.Configure(d.env)
	if err != nil || len(changed) != 1 {
		t.Fatalf("configure changed=%v err=%v", changed, err)
	}
	if f := d.findings()["vscode.server_env"]; f.Status != collect.CheckOK {
		t.Fatalf("after fix = %+v", f)
	}
	// Otro binario (reinstalado en otra ruta): distinto y reparable.
	d.env.ForgeExe = "/opt/forge/forge"
	if f := d.findings()["vscode.server_env"]; f.Code != "server_env_different" || !f.Fixable {
		t.Fatalf("other exe = %+v", f)
	}
}
