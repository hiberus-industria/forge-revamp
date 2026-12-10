package service

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// unitName es la unidad de usuario de systemd.
const unitName = "forge.service"

func (e Env) unitPath() string {
	cfg := e.Getenv("XDG_CONFIG_HOME")
	if cfg == "" {
		cfg = filepath.Join(e.UserHome, ".config")
	}
	return filepath.Join(cfg, "systemd", "user", unitName)
}

// unit es el servicio de usuario: arranca con la sesión y systemd lo relanza
// si termina con error o por una señal no limpia (Restart=on-failure). La
// salida limpia por inactividad en WSL no lo relanza (la siguiente terminal o
// VS Code lo arranca). Sin enable-linger, que exige administrador: el daemon
// corre mientras haya sesión.
func unit(e Env) string {
	return `# Lo gestiona Forge (forge setup / forge uninstall).
[Unit]
Description=Forge: lectura y envío del uso de IA

[Service]
ExecStart=` + systemdQuote(e.Exe) + ` daemon
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
`
}

// systemdQuote entrecomilla un argumento de ExecStart (comillas dobles,
// escapes C y % de los especificadores).
func systemdQuote(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `"`, `\"`, `%`, `%%`)
	return `"` + r.Replace(s) + `"`
}

// systemdUser dice si hay un systemd de usuario al que hablar.
func (e Env) systemdUser(ctx context.Context) bool {
	if e.SystemdBooted != nil && !e.SystemdBooted() {
		return false
	}
	return e.Run(ctx, "systemctl", "--user", "show-environment") == nil
}

func installSystemd(ctx context.Context, e Env) error {
	if err := textfile.WriteAtomic(e.unitPath(), []byte(unit(e)), 0o644); err != nil {
		return err
	}
	for _, args := range [][]string{{"daemon-reload"}, {"enable", unitName}, {"restart", unitName}} {
		if err := e.Run(ctx, "systemctl", append([]string{"--user"}, args...)...); err != nil {
			return fmt.Errorf("install systemd user service: %w", err)
		}
	}
	return nil
}

func uninstallSystemd(ctx context.Context, e Env) error {
	if !fileExists(e.unitPath()) {
		return nil
	}
	_ = e.Run(ctx, "systemctl", "--user", "disable", "--now", unitName)
	if err := os.Remove(e.unitPath()); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("remove systemd unit: %w", err)
	}
	_ = e.Run(ctx, "systemctl", "--user", "daemon-reload")
	return nil
}

func checkSystemd(e Env) (Status, error) {
	st := Status{Mechanism: "systemd --user"}
	b, err := os.ReadFile(e.unitPath())
	if errors.Is(err, os.ErrNotExist) {
		return st, nil
	}
	if err != nil {
		return st, fmt.Errorf("read systemd unit: %w", err)
	}
	st.Installed = true
	if string(b) != unit(e) {
		st.Problems = append(st.Problems, "el servicio de systemd no apunta a este binario o se ha editado")
	}
	if e.Run(context.Background(), "systemctl", "--user", "is-enabled", "--quiet", unitName) != nil {
		st.Problems = append(st.Problems, "el servicio de systemd no está habilitado")
	}
	return st, nil
}
