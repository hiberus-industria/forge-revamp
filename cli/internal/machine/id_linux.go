package machine

import (
	"fmt"
	"os"
	"strings"
)

// osID lee el machine-id de systemd/dbus. Cada distro WSL tiene el suyo, como
// su ~/forge (D65).
func osID() (string, error) {
	return readFirst("/etc/machine-id", "/var/lib/dbus/machine-id")
}

// readFirst devuelve el contenido del primer fichero legible y no vacío.
func readFirst(paths ...string) (string, error) {
	for _, p := range paths {
		raw, err := os.ReadFile(p)
		if err == nil && strings.TrimSpace(string(raw)) != "" {
			return string(raw), nil
		}
	}
	return "", fmt.Errorf("%w: none of %s", ErrNoMachineID, strings.Join(paths, ", "))
}
