package copilot

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

func env(t *testing.T, goos string) harnesscfg.Env {
	home := filepath.Join(t.TempDir(), "it's & me")
	return harnesscfg.Env{UserHome: home, ForgeHome: filepath.Join(home, "forge"), ForgeExe: filepath.Join(home, "bin", "forge"), GOOS: goos, Port: 47318, Root: home}
}

// userEnv son las variables de usuario de un Windows de mentira.
type userEnv map[string]string

func (u userEnv) Get(name string) (string, bool, error) {
	v, ok := u[name]
	return v, ok, nil
}

func (u userEnv) Set(name, value string) error {
	u[name] = value
	return nil
}

func (u userEnv) Unset(name string) error {
	delete(u, name)
	return nil
}

func inspect(t *testing.T, e harnesscfg.Env) harnesscfg.Inspection {
	t.Helper()
	i, err := Tool{}.Inspect(context.Background(), e)
	if err != nil {
		t.Fatal(err)
	}
	return i
}

func apply(t *testing.T, e harnesscfg.Env) harnesscfg.Change {
	t.Helper()
	c, err := Tool{}.Apply(context.Background(), e)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func remove(t *testing.T, e harnesscfg.Env) {
	t.Helper()
	if _, err := (Tool{}).Remove(context.Background(), e); err != nil {
		t.Fatal(err)
	}
}

func TestWindowsUserVariable(t *testing.T) {
	e, vars := env(t, "windows"), userEnv{"Path": "x"}
	e.UserEnv = vars
	if c := apply(t, e); !c.Telemetry || vars[harnesscfg.CopilotFileVar] != file(e) {
		t.Fatalf("change %+v, variables %v", c, vars)
	}
	if c := apply(t, e); len(c.Files) > 0 || inspect(t, e).State != harnesscfg.Applied {
		t.Fatalf("second time: %+v", c)
	}
	remove(t, e)
	if len(vars) != 1 {
		t.Fatalf("left %v", vars)
	}
	vars[harnesscfg.CopilotFileVar] = `D:\mine.jsonl`
	if apply(t, e); inspect(t, e).State != harnesscfg.OtherDestination {
		t.Fatalf("state = %+v", inspect(t, e))
	}
	if remove(t, e); vars[harnesscfg.CopilotFileVar] != `D:\mine.jsonl` {
		t.Fatalf("the person's variable is gone: %v", vars)
	}
}

func TestMacLaunchAgent(t *testing.T) {
	e, session := env(t, "darwin"), map[string]string{}
	e.Run = func(_ context.Context, name string, args ...string) ([]byte, error) {
		if name != "launchctl" {
			t.Errorf("%s executed", name)
		}
		switch args[0] {
		case "getenv":
			if v, ok := session[args[1]]; ok {
				return []byte(v + "\n"), nil
			}
			return nil, errors.New("not set")
		case "setenv":
			session[args[1]] = args[2]
		case "unsetenv":
			delete(session, args[1])
		}
		return nil, nil
	}
	if c := apply(t, e); !c.Telemetry || session[harnesscfg.CopilotFileVar] != file(e) {
		t.Fatalf("change %+v, session %v", c, session)
	}
	raw, err := os.ReadFile(filepath.Join(e.UserHome, "Library", "LaunchAgents", "com.hiberus.forge.copilot-env.plist"))
	if err != nil {
		t.Fatal(err)
	}
	var plist struct {
		Strings []string `xml:"dict>array>string"`
	}
	if err := xml.Unmarshal(raw, &plist); err != nil || strings.Join(plist.Strings, "|") != "/bin/launchctl|setenv|"+harnesscfg.CopilotFileVar+"|"+file(e) {
		t.Fatalf("%v: %q", err, plist.Strings)
	}
	if c := apply(t, e); len(c.Files) > 0 || inspect(t, e).State != harnesscfg.Applied {
		t.Fatalf("second time: %+v", c)
	}
	delete(session, harnesscfg.CopilotFileVar) // quitada a mano en esta sesión
	if inspect(t, e).State != harnesscfg.Missing {
		t.Fatal("the running session is not checked")
	}
	apply(t, e)
	remove(t, e)
	if _, err := os.Stat(agentPath(e)); !os.IsNotExist(err) || len(session) > 0 {
		t.Fatalf("left %v, %v", err, session)
	}
	apply(t, e)
	session[harnesscfg.CopilotFileVar] = "/srv/mine.jsonl" // de la persona, después
	if remove(t, e); session[harnesscfg.CopilotFileVar] != "/srv/mine.jsonl" {
		t.Fatalf("the person's variable is gone: %v", session)
	}
	delete(session, harnesscfg.CopilotFileVar)
	session[harnesscfg.EndpointVar] = "http://collector:4318"
	if apply(t, e); inspect(t, e).State != harnesscfg.OtherDestination || len(session) != 1 {
		t.Fatalf("state = %+v, session %v", inspect(t, e), session)
	}
}

// El bloque se ejecuta en un shell de verdad: pone la variable, o respeta el destino que
// ya hubiera.
func TestShellBlock(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell startup files")
	}
	e := env(t, "linux")
	for _, shell := range []string{"sh", "bash", "zsh", "fish"} {
		exe, err := exec.LookPath(shell)
		if err != nil {
			continue
		}
		s := textfile.ShellFile{Fish: shell == "fish"}
		for given, want := range map[string]string{
			"A=1":                                    file(e),
			"COPILOT_OTEL_EXPORTER_TYPE=":            file(e),
			harnesscfg.CopilotTypeVar + "=file":      file(e),
			enabledVar + "=false":                    file(e),
			harnesscfg.CopilotFileVar + "=x":         "x",
			harnesscfg.CopilotTypeVar + "=otlp-http": "",
			harnesscfg.EndpointVar + "=x":            "",
			enabledVar + "=true":                     "",
			enabledVar + "=True":                     "",
		} {
			cmd := exec.Command(exe, "-c", block(e, s)+"printenv "+harnesscfg.CopilotFileVar+"; true")
			cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + t.TempDir(), given}
			out, err := cmd.Output()
			if got := strings.TrimSuffix(string(out), "\n"); err != nil || got != want {
				t.Errorf("%s with %s: %q, %v; want %q", shell, given, got, err, want)
			}
		}
	}
}

// El estado que se cuenta es lo que hace el bloque: Applied solo si pone la variable.
func TestInspectAgreesWithTheShellBlock(t *testing.T) {
	sh, err := exec.LookPath("sh")
	if err != nil || runtime.GOOS == "windows" {
		t.Skip("shell startup files")
	}
	for line, applied := range map[string]bool{
		"export COPILOT_OTEL_EXPORTER_TYPE=file":        true,
		"export COPILOT_OTEL_ENABLED=false":             true,
		"export COPILOT_OTEL_EXPORTER_TYPE=otlp-http":   false,
		"export COPILOT_OTEL_ENABLED=true":              false,
		"export OTEL_EXPORTER_OTLP_ENDPOINT=https://x":  false,
		"export COPILOT_OTEL_FILE_EXPORTER_PATH=/x.log": false,
	} {
		e := env(t, "linux")
		profile := filepath.Join(e.UserHome, ".profile")
		apply(t, e)
		raw, err := os.ReadFile(profile)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(profile, append([]byte(line+"\n"), raw...), 0o600); err != nil {
			t.Fatal(err)
		}
		out, err := exec.Command(sh, "-c", `. "$1"; printenv `+harnesscfg.CopilotFileVar+`; true`, "sh", profile).Output()
		if err != nil {
			t.Fatal(err)
		}
		want := harnesscfg.OtherDestination
		if applied {
			want = harnesscfg.Applied
		}
		if s := inspect(t, e); s.State != want || applied != (strings.TrimSpace(string(out)) == file(e)) {
			t.Errorf("%s: %+v, and the variable is %q", line, s, out)
		}
	}
}

func TestDetectNeedsTheProgram(t *testing.T) {
	for _, c := range []struct{ goos, program string }{
		{"windows", "AppData/Roaming/npm/copilot.cmd"}, {"windows", ".local/bin/copilot.exe"},
		{"darwin", "/opt/homebrew/bin/copilot"}, {"linux", "/usr/local/bin/copilot"}, {"linux", ".npm-global/bin/copilot"},
	} {
		e := env(t, c.goos)
		p := filepath.Join(e.UserHome, filepath.FromSlash(c.program))
		if strings.HasPrefix(c.program, "/") {
			p = e.System(c.program)
		}
		if err := errors.Join(os.MkdirAll(filepath.Dir(p), 0o755), os.WriteFile(p, nil, 0o755)); err != nil {
			t.Fatal(err)
		}
		if !(Tool{}).Detect(e).Installed {
			t.Errorf("%s: %s not found", c.goos, c.program)
		}
	}
	e := env(t, "linux")
	if err := os.MkdirAll(filepath.Join(e.UserHome, ".copilot", "hooks"), 0o755); err != nil {
		t.Fatal(err)
	}
	if (Tool{}).Detect(e).Installed {
		t.Fatal("~/.copilot is also VS Code's")
	}
	bin := filepath.Join(e.UserHome, "node", "bin")
	if err := os.MkdirAll(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bin, "copilot"), nil, 0o755); err != nil {
		t.Fatal(err)
	}
	e.Getenv = func(k string) string {
		return map[string]string{"PATH": "/none" + string(filepath.ListSeparator) + bin}[k]
	}
	if !(Tool{}).Detect(e).Installed {
		t.Fatal("not found in PATH")
	}
}

// La orden de los avisos funciona en el shell que la lanza, con espacios y comillas en la
// ruta.
func TestHookCommand(t *testing.T) {
	e := env(t, "linux")
	if err := os.MkdirAll(filepath.Dir(e.ForgeExe), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(e.ForgeExe, []byte("#!/bin/sh\necho \"$@\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := ApplyHooks(e); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(HookFile(e))
	if err != nil {
		t.Fatal(err)
	}
	var set hookSet
	if err := json.Unmarshal(raw, &set); err != nil || !ownHooks(raw) || len(set.Hooks["agentStop"]) != 1 {
		t.Fatalf("%v, hooks:\n%s", err, raw)
	}
	if strings.Contains(string(raw), "sessionStart") || strings.Contains(string(raw), "subagentStop") {
		t.Fatal("hooks that receive text")
	}
	if runtime.GOOS != "windows" {
		out, err := exec.Command("sh", "-c", set.Hooks["agentStop"][0].Bash).Output()
		if err != nil || string(out) != "hook agentStop\n" {
			t.Fatalf("%q, %v", out, err)
		}
	}
	if _, err := RemoveHooks(e); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Dir(HookFile(e))); !os.IsNotExist(err) {
		t.Fatal("empty hooks folder kept")
	}
}
