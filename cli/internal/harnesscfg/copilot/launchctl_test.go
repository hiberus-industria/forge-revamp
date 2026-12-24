//go:build darwin

package copilot

import (
	"context"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
)

// Con el launchctl de verdad: lo que se abra después ve la variable, y al quitarla, no.
// Cambia la sesión de quien lo lanza: solo en la CI.
func TestLaunchctlVariable(t *testing.T) {
	if os.Getenv("FORGE_LAUNCHCTL_E2E") == "" {
		t.Skip("FORGE_LAUNCHCTL_E2E not set")
	}
	e := env(t, "darwin")
	e.Run = func(ctx context.Context, name string, args ...string) ([]byte, error) {
		return exec.CommandContext(ctx, name, args...).Output()
	}
	session := func() string {
		out, _ := exec.Command("launchctl", "getenv", harnesscfg.CopilotFileVar).Output()
		return strings.TrimSpace(string(out))
	}
	t.Cleanup(func() { _ = exec.Command("launchctl", "unsetenv", harnesscfg.CopilotFileVar).Run() })
	if inspect(t, e).State != harnesscfg.Missing {
		t.Fatalf("state = %+v", inspect(t, e))
	}
	if apply(t, e); session() != file(e) || inspect(t, e).State != harnesscfg.Applied {
		t.Fatalf("session = %q, state = %+v", session(), inspect(t, e))
	}
	if out, err := exec.Command("plutil", "-lint", agentPath(e)).CombinedOutput(); err != nil {
		t.Errorf("plist: %v: %s", err, out)
	}
	// El agente la pone él solo, como al iniciar sesión.
	if err := exec.Command("launchctl", "unsetenv", harnesscfg.CopilotFileVar).Run(); err != nil {
		t.Fatal(err)
	}
	domain := "gui/" + strings.TrimSpace(output(t, "id", "-u"))
	if out, err := exec.Command("launchctl", "bootstrap", domain, agentPath(e)).CombinedOutput(); err != nil {
		t.Fatalf("bootstrap: %v: %s", err, out)
	}
	t.Cleanup(func() { _ = exec.Command("launchctl", "bootout", domain+"/"+agentLabel).Run() })
	for deadline := time.Now().Add(20 * time.Second); session() != file(e); time.Sleep(50 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the agent does not set the variable")
		}
	}
	if remove(t, e); session() != "" {
		t.Fatalf("still in the session: %q", session())
	}
}

func output(t *testing.T, name string, args ...string) string {
	t.Helper()
	out, err := exec.Command(name, args...).Output()
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}
