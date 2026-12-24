package service

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
	"github.com/hiberus-industria/forge/cli/internal/home"
)

// unitName es la unidad de usuario del daemon; receiverUnit, sin extensión, las
// dos del receptor.
const (
	unitName     = "forge.service"
	receiverUnit = "forge-receiver"
)

func (e Env) unitPath() string { return e.userUnit(unitName) }

func (e Env) userUnit(name string) string {
	return filepath.Join(e.userConfig(), "systemd", "user", name)
}

// userConfig es la carpeta de configuración de la persona.
func (e Env) userConfig() string {
	if cfg := e.Getenv("XDG_CONFIG_HOME"); cfg != "" {
		return cfg
	}
	return filepath.Join(e.UserHome, ".config")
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

// wantsLink es el enlace que crea systemctl enable.
func wantsLink(target, unit string) string { return filepath.Join(target+".wants", unit) }

// removeWantsLink lo borra, y su carpeta si queda vacía. No lo hace systemctl disable
// porque, si falta la unidad, no lo encuentra en todas las versiones.
func removeWantsLink(path string) error {
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("remove systemd link: %w", err)
	}
	_ = os.Remove(filepath.Dir(path))
	return nil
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
	if !e.systemdUser(ctx) {
		return ErrNoSystemd
	}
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
	// Aunque falte el fichero: el servicio puede seguir cargado y en marcha.
	_ = e.Run(ctx, "systemctl", "--user", "stop", unitName)
	err := removeWantsLink(e.userUnit(wantsLink("default.target", unitName)))
	if rerr := os.Remove(e.unitPath()); rerr != nil && !errors.Is(rerr, os.ErrNotExist) {
		err = errors.Join(err, fmt.Errorf("remove systemd unit: %w", rerr))
	}
	_ = e.Run(ctx, "systemctl", "--user", "daemon-reload")
	return err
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

// receiverSocket es el puerto del receptor: lo abre systemd y lo conserva aunque el
// receptor caiga. Sin límite de arranques, que por defecto lo cerraría: un receptor
// que falla siempre no puede dejar a las herramientas sin puerto.
func receiverSocket(port int) string {
	return `# Lo gestiona Forge (forge setup / forge uninstall).
[Unit]
Description=Forge: puerto de telemetría de las herramientas de IA

[Socket]
` + systemdPort(port) + `TriggerLimitIntervalSec=0

[Install]
WantedBy=sockets.target
`
}

func systemdPort(port int) string { return "ListenStream=127.0.0.1:" + strconv.Itoa(port) + "\n" }

// receiverService lo arranca su .socket con la primera conexión. Si cae vuelve solo,
// sin esperar a otra. La pausa es para un binario roto o borrado, que no puede
// esperar él: sin ella, systemd lo intentaría cientos de veces por segundo.
func receiverService(e Env) string {
	env := ""
	if e.ReceiverName != "" {
		env = "Environment=" + systemdQuote(home.DevEnv+"="+e.Forge.Root()) + "\n"
	}
	return `# Lo gestiona Forge (forge setup / forge uninstall).
[Unit]
Description=Forge: receptor de telemetría
StartLimitIntervalSec=0

[Service]
ExecStart=` + systemdQuote(e.Exe) + ` receiver --socket systemd
Restart=on-failure
RestartSec=200ms
` + env
}

func systemdHolder(e Env, port int) portHolder {
	name := receiverUnit
	if e.ReceiverName != "" {
		name = e.ReceiverName
	}
	socket, service := name+".socket", name+".service"
	systemctl := func(ctx context.Context, args ...string) error {
		return e.Run(ctx, "systemctl", append([]string{"--user"}, args...)...)
	}
	return portHolder{
		mechanism: "systemd --user",
		defs:      []definition{{e.userUnit(socket), receiverSocket(port)}, {e.userUnit(service), receiverService(e)}},
		portText:  systemdPort(port),
		enabled:   func(ctx context.Context) bool { return systemctl(ctx, "is-enabled", "--quiet", socket) == nil },
		enable:    func(ctx context.Context) error { return systemctl(ctx, "enable", socket) },
		link:      e.userUnit(wantsLink("sockets.target", socket)),
		// Nunca restart del .socket: con el servicio en marcha, systemd se niega y lo
		// deja cerrado.
		start: func(ctx context.Context) error {
			for _, args := range [][]string{{"daemon-reload"}, {"enable", socket}, {"start", socket}} {
				if err := systemctl(ctx, args...); err != nil {
					return fmt.Errorf("install receiver units: %w", err)
				}
			}
			return nil
		},
		stop: func(ctx context.Context) {
			_ = systemctl(ctx, "stop", service, socket)
		},
	}
}
