package vscode

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

const outfile = "/home/ana/forge/telemetry/vscode/copilot-chat.jsonl"

func write(t *testing.T, p, s string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(s), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestCheckSettings(t *testing.T) {
	const others = `"editor.fontSize": 14, // "github.copilot.chat.otel.enabled": true,
	`
	const mine = `"github.copilot.chat.otel.enabled": true, "github.copilot.chat.otel.exporterType": "file",
	"github.copilot.chat.otel.outfile": "` + outfile + `", "github.copilot.chat.otel.captureContent": false,`
	p := filepath.Join(t.TempDir(), "settings.json")
	for name, c := range map[string]struct {
		content                       string
		missing, different, forbidden int
	}{
		"missing file": {"", 4, 0, 0},
		"another one":  {"{" + others + `"github.copilot.chat.otel.exporterType": "otlp-http"}`, 3, 1, 0},
		"Forge's":      {"{" + others + mine + "}", 0, 0, 0},
		"agent host":   {"{" + mine + `"chat.agentHost.otel.enabled": true}`, 0, 0, 1},
	} {
		if c.content != "" {
			write(t, p, c.content)
		} else {
			_ = os.Remove(p)
		}
		st, err := CheckSettings(p, outfile)
		if err != nil || len(st.Missing) != c.missing || len(st.Different) != c.different || len(st.Forbidden) != c.forbidden || st.OK() != (c.missing+c.different+c.forbidden == 0) {
			t.Errorf("%s: %+v, %v", name, st, err)
		}
	}
	write(t, p, `{ "editor.fontSize": 14 "x": }`)
	if _, err := CheckSettings(p, outfile); err == nil {
		t.Error("want error for invalid JSONC")
	}
}

func TestPaths(t *testing.T) {
	getenv := func(m map[string]string) func(string) string { return func(k string) string { return m[k] } }
	cases := []struct {
		goos, home string
		env        map[string]string
		want       string
	}{
		{"windows", `C:\Users\ana`, map[string]string{"APPDATA": `C:\Users\ana\AppData\Roaming`}, `C:\Users\ana\AppData\Roaming\Code\User\settings.json`},
		{"windows", `C:\Users\ana`, nil, `C:\Users\ana\AppData\Roaming\Code\User\settings.json`},
		{"darwin", "/Users/ana", nil, "/Users/ana/Library/Application Support/Code/User/settings.json"},
		{"linux", "/home/ana", nil, "/home/ana/.config/Code/User/settings.json"},
		{"linux", "/home/ana", map[string]string{"XDG_CONFIG_HOME": "/cfg"}, "/cfg/Code/User/settings.json"},
	}
	for _, c := range cases {
		if got := SettingsPath(c.goos, c.home, getenv(c.env)); got != c.want {
			t.Errorf("SettingsPath(%s) = %q, want %q", c.goos, got, c.want)
		}
	}
	if got := OutFile("windows", `C:\Users\ana\forge`); got != `C:\Users\ana\forge\telemetry\vscode\copilot-chat.jsonl` {
		t.Errorf("windows OutFile = %q", got)
	}
	if got := OutFile("linux", "/home/ana/forge"); got != "/home/ana/forge/telemetry/vscode/copilot-chat.jsonl" {
		t.Errorf("linux OutFile = %q", got)
	}
	if _, ok := ServerEnvSetupPath("linux", "/home/ana", getenv(nil)); ok {
		t.Error("server-env-setup outside WSL")
	}
	if _, ok := ServerEnvSetupPath("windows", `C:\Users\ana`, getenv(map[string]string{"WSL_DISTRO_NAME": "x"})); ok {
		t.Error("server-env-setup on windows")
	}
	got, ok := ServerEnvSetupPath("linux", "/home/ana", getenv(map[string]string{"WSL_DISTRO_NAME": "Ubuntu"}))
	if !ok || got != "/home/ana/.vscode-server/server-env-setup" {
		t.Errorf("ServerEnvSetupPath = %q, %v", got, ok)
	}
}

func TestCheckServerEnv(t *testing.T) {
	const exe = "/home/o'neil/.local/bin/forge"
	p := filepath.Join(t.TempDir(), ".vscode-server", "server-env-setup")
	check := func(out string) Status {
		t.Helper()
		st, err := CheckServerEnv(p, out, exe)
		if err != nil {
			t.Fatal(err)
		}
		return st
	}
	if st := check(outfile); len(st.Missing) != 1 {
		t.Errorf("no file: %+v", st)
	}
	write(t, p, "export A=1\n"+serverEnvBlock(outfile, exe)+"export B=2\n")
	if st := check(outfile); !st.OK() {
		t.Errorf("Forge's block: %+v", st)
	}
	if st := check("/other.jsonl"); len(st.Different) != 1 {
		t.Errorf("another file: %+v", st)
	}
	write(t, p, textfile.ShellMarkers.Start+"\nexport X=1\n")
	if _, err := CheckServerEnv(p, outfile, exe); err == nil {
		t.Error("want error for broken markers")
	}
}
