package userenv

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"golang.org/x/sys/windows/registry"
)

func TestSetGetUnset(t *testing.T) {
	s := store{`Software\ForgeTest\Environment` + strconv.Itoa(os.Getpid())}
	t.Cleanup(func() { _ = registry.DeleteKey(registry.CURRENT_USER, s.key) })
	if _, ok, err := s.Get("A"); ok || err != nil {
		t.Fatalf("without key: %v, %v", ok, err)
	}
	const value = `C:\Users\ana maría\forge\telemetry\copilot-cli.jsonl`
	if err := s.Set("A", value); err != nil {
		t.Fatal(err)
	}
	if v, ok, err := s.Get("A"); v != value || !ok || err != nil {
		t.Fatalf("Get = %q, %v, %v", v, ok, err)
	}
	for range 2 { // quitarla dos veces no falla
		if err := s.Unset("A"); err != nil {
			t.Fatal(err)
		}
	}
	if _, ok, _ := s.Get("A"); ok {
		t.Fatal("still there")
	}
}

// Una consola nueva ve la variable. Escribe en el entorno del usuario: solo en la CI.
func TestNewConsoleSeesTheVariable(t *testing.T) {
	if os.Getenv("FORGE_USERENV_E2E") == "" {
		t.Skip("FORGE_USERENV_E2E not set")
	}
	const name = "FORGE_TEST_VARIABLE"
	s := New()
	if err := s.Set(name, "yes"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Unset(name) })
	out := filepath.Join(t.TempDir(), "out.txt")
	script := `Start-Process -UseNewEnvironment -Wait -WindowStyle Hidden cmd.exe -ArgumentList '/c echo %` + name + `%> "` + out + `"'`
	if msg, err := exec.Command("powershell", "-NoProfile", "-Command", script).CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, msg)
	}
	got, err := os.ReadFile(out)
	if err != nil || strings.TrimSpace(string(got)) != "yes" {
		t.Fatalf("new console sees %q, %v", got, err)
	}
}
