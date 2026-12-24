//go:build !windows

package setup

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// La orden que se enseña deja systemd activado sin tocar el resto del fichero.
func TestSystemdHintCommandWorks(t *testing.T) {
	if b, err := exec.Command("sed", "--version").CombinedOutput(); err != nil || !strings.Contains(string(b), "GNU") {
		t.Skip("needs GNU sed, the one in every WSL distro")
	}
	for name, tc := range map[string]struct{ conf, want string }{
		"no file":    {"", "\n[boot]\nsystemd=true\n"},
		"other keys": {"[user]\ndefault=ana\n", "[user]\ndefault=ana\n\n[boot]\nsystemd=true\n"},
		"no newline": {"[user]\ndefault=ana", "[user]\ndefault=ana\n[boot]\nsystemd=true\n"},
		"turned off": {"[boot]\nsystemd = false\ncommand=x\n[user]\ndefault=ana\n", "[boot]\nsystemd=true\ncommand=x\n[user]\ndefault=ana\n"},
		"boot alone": {"[boot]\ncommand=x\n", "[boot]\nsystemd=true\ncommand=x\n"},
	} {
		t.Run(name, func(t *testing.T) {
			file := filepath.Join(t.TempDir(), "wsl.conf")
			if tc.conf != "" {
				if err := os.WriteFile(file, []byte(tc.conf), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			var command string
			for _, l := range strings.Split(SystemdHint(tc.conf), "\n") {
				if strings.Contains(l, "sudo") {
					command = strings.ReplaceAll(strings.ReplaceAll(l, "/etc/wsl.conf", file), "sudo ", "")
				}
			}
			if out, err := exec.Command("bash", "-c", command).CombinedOutput(); err != nil {
				t.Fatalf("%s: %v: %s", command, err, out)
			}
			got, err := os.ReadFile(file)
			if err != nil || string(got) != tc.want {
				t.Fatalf("%s\n%q, want %q (%v)", command, got, tc.want, err)
			}
		})
	}
}
