// Package service instala y arranca el receptor y el daemon como servicios de
// usuario, sin administrador (08 § Servicio sin administrador, D6, D14):
//
//   - macOS: un LaunchAgent para cada uno; launchd guarda el puerto del receptor.
//   - Linux: systemd --user; el puerto del receptor lo guarda su .socket.
//   - WSL2: como en Linux y, si la distro no tiene systemd, el guardián (forge guard),
//     que guarda el puerto y lanza los dos; lo arranca forge daemon --ensure desde los
//     ficheros de arranque del shell y desde server-env-setup de VS Code.
//   - Windows: valor Forge en HKCU\…\Run → forge-daemon.exe, el guardián.
//
// Ensure es la segunda red: cualquier comando forge lo llama y arranca lo que
// falte.
package service

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/config"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/receiver"
)

// Platform es el mecanismo de servicio que toca.
type Platform string

// Plataformas.
const (
	MacOS   Platform = "darwin"
	Linux   Platform = "linux"
	WSL     Platform = "wsl"
	Windows Platform = "windows"
)

// DetectPlatform devuelve la plataforma de este proceso.
func DetectPlatform() Platform {
	switch runtime.GOOS {
	case "darwin":
		return MacOS
	case "windows":
		return Windows
	}
	if IsWSL() {
		return WSL
	}
	return Linux
}

// IsWSL dice si el proceso corre en una distro de WSL. WSL_DISTRO_NAME no
// llega a los procesos que lanza systemd: se mira también el kernel.
func IsWSL() bool {
	if runtime.GOOS != "linux" {
		return false
	}
	if os.Getenv("WSL_DISTRO_NAME") != "" {
		return true
	}
	b, err := os.ReadFile("/proc/sys/kernel/osrelease")
	return err == nil && strings.Contains(strings.ToLower(string(b)), "microsoft")
}

// Env es lo que el servicio necesita del sistema. Los campos de función se
// sustituyen en los tests.
type Env struct {
	Platform Platform
	// UserHome es el home del usuario (no ~/forge).
	UserHome string
	// Forge es el centro Forge (~/forge).
	Forge home.Home
	// Exe es la ruta absoluta del binario forge.
	Exe string
	// UID es el id de usuario (launchctl gui/<uid>).
	UID    int
	Getenv func(string) string
	// Run ejecuta un comando del sistema (launchctl, systemctl) y espera.
	Run func(ctx context.Context, name string, args ...string) error
	// Spawn arranca un proceso desacoplado de este (sin consola, sin esperar).
	Spawn func(exe string, args ...string) error
	// SystemdBooted dice si el sistema arrancó con systemd.
	SystemdBooted func() bool
	// Probe comprueba que el puerto de telemetría atiende, y es de este centro.
	Probe func(ctx context.Context, port int, id string) error
	// PortFree dice si nadie tiene el puerto.
	PortFree func(port int) bool
	// ReceiverName, solo en pruebas, da otro nombre al servicio del receptor y lo
	// ata a Forge: sin él, una prueba pisaría el de quien la lanza.
	ReceiverName string
}

// DefaultEnv es el entorno real de este proceso.
func DefaultEnv(forge home.Home) (Env, error) {
	uh, err := os.UserHomeDir()
	if err != nil {
		return Env{}, fmt.Errorf("resolve user home: %w", err)
	}
	exe, err := Executable()
	if err != nil {
		return Env{}, err
	}
	return Env{
		Platform: DetectPlatform(), UserHome: uh, Forge: forge, Exe: exe, UID: os.Getuid(),
		Getenv: os.Getenv, Run: run, Spawn: Spawn,
		SystemdBooted: func() bool {
			_, err := os.Stat("/run/systemd/system")
			return err == nil
		},
		Probe: receiver.Probe, PortFree: portFree,
	}, nil
}

// Executable es la ruta absoluta y sin enlaces del binario en curso.
func Executable() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", fmt.Errorf("resolve forge binary: %w", err)
	}
	if r, err := filepath.EvalSymlinks(exe); err == nil {
		exe = r
	}
	return exe, nil
}

func run(ctx context.Context, name string, args ...string) error {
	out, err := exec.CommandContext(ctx, name, args...).CombinedOutput()
	if err != nil {
		return fmt.Errorf("%s %s: %w: %s", name, strings.Join(args, " "), err, strings.TrimSpace(string(out)))
	}
	return nil
}

const (
	// SupervisorName es el binario del guardián de Windows, junto a forge.exe.
	SupervisorName = "forge-daemon.exe"
	// GuardCommand es el comando de forge que hace de guardián en WSL sin systemd.
	GuardCommand = "guard"
)

// Supervisor es la ruta del guardián de Windows junto al binario forge.
func (e Env) Supervisor() string { return filepath.Join(filepath.Dir(e.Exe), SupervisorName) }

// Status es el estado de la instalación del servicio.
type Status struct {
	// Mechanism describe el mecanismo («LaunchAgent», «systemd --user»…).
	Mechanism string
	// Installed: el servicio está registrado (sin él solo queda --ensure).
	Installed bool
	// Running: hay un daemon, o el guardián que lo lanza, en este centro.
	Running bool
	// Problems son los fallos de la instalación (forge doctor, P1.7).
	Problems []string
}

// ErrUnsupported indica una plataforma sin servicio.
var ErrUnsupported = errors.New("service not supported on this platform")

// Install registra el receptor y el daemon y arranca los dos. Es idempotente. Que
// el receptor no se pueda instalar no impide instalar el daemon (ReceiverError).
func Install(ctx context.Context, e Env) error {
	guarded := e.canHoldPort(ctx) != nil && e.hasGuard()
	install := InstallReceiver
	if guarded {
		install = prepareGuard
	} else if e.hasGuard() {
		// De cuando no había systemd, o de antes de instalar el servicio. Los comandos
		// forge lo relanzan hasta que está forge.service, que es lo último.
		lock, err := stopGuard(ctx, e)
		if err != nil {
			return err
		}
		defer func() { _ = lock.Unlock() }()
	}
	rerr := install(ctx, e)
	if err := InstallDaemon(ctx, e); err != nil {
		return err
	}
	if guarded && rerr == nil {
		rerr = checkGuard(ctx, e)
	}
	if rerr != nil {
		return &ReceiverError{Err: rerr}
	}
	return nil
}

// InstallDaemon registra el servicio del daemon y lo arranca: reescribe la
// definición con la ruta actual del binario.
func InstallDaemon(ctx context.Context, e Env) error {
	switch e.Platform {
	case MacOS:
		return installLaunchd(ctx, e)
	case Linux:
		return installSystemd(ctx, e)
	case WSL:
		if err := installProfiles(e); err != nil {
			return err
		}
		if e.systemdUser(ctx) {
			return installSystemd(ctx, e)
		}
		_, err := Ensure(ctx, e)
		return err
	case Windows:
		if err := setRunKey(runValue(e)); err != nil {
			return err
		}
		_, err := Ensure(ctx, e)
		return err
	}
	return fmt.Errorf("%w: %s", ErrUnsupported, e.Platform)
}

// Uninstall quita el receptor y el daemon. Con launchd y systemd además los para;
// con el guardián siguen hasta la señal de parada (internal/control).
func Uninstall(ctx context.Context, e Env) error {
	return errors.Join(UninstallReceiver(ctx, e), uninstallDaemon(ctx, e))
}

func uninstallDaemon(ctx context.Context, e Env) error {
	switch e.Platform {
	case MacOS:
		return uninstallLaunchd(ctx, e)
	case Linux:
		return uninstallSystemd(ctx, e)
	case WSL:
		return errors.Join(uninstallProfiles(e), uninstallSystemd(ctx, e))
	case Windows:
		return deleteRunKey()
	}
	return fmt.Errorf("%w: %s", ErrUnsupported, e.Platform)
}

// Check describe el servicio del daemon.
func Check(ctx context.Context, e Env) (Status, error) {
	var st Status
	var err error
	switch e.Platform {
	case MacOS:
		st, err = checkLaunchd(e)
	case Linux:
		st, err = checkSystemd(e)
	case WSL:
		st, err = checkWSL(ctx, e)
	case Windows:
		st, err = checkRunKey(e)
	default:
		return Status{}, fmt.Errorf("%w: %s", ErrUnsupported, e.Platform)
	}
	if err != nil {
		return st, err
	}
	if st.Running, err = Running(e); err != nil {
		return st, err
	}
	if st.Installed && st.Running && e.usesGuard() {
		guarded, err := GuardRunning(e)
		if err != nil {
			return st, err
		}
		if !guarded {
			st.Problems = append(st.Problems, "el guardián del puerto de telemetría está parado")
		}
	}
	return st, nil
}

// Running dice si hay un daemon, o el guardián que lo lanza, en este centro.
func Running(e Env) (bool, error) {
	held, err := Held(e.Forge.DaemonLock())
	if err != nil || held {
		return held, err
	}
	return GuardRunning(e)
}

// Stopped dice si no queda ningún proceso de Forge en este centro, tampoco el
// receptor.
func Stopped(e Env) (bool, error) {
	running, err := Running(e)
	if err != nil || running {
		return false, err
	}
	held, err := Held(e.Forge.ReceiverLock())
	return !held, err
}

// WaitRunning espera hasta timeout a que haya un daemon (tras Install o
// Ensure, el proceso nuevo tarda un momento en tomar el lock).
func WaitRunning(e Env, timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for {
		if ok, err := Running(e); err == nil && ok {
			return true
		}
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(100 * time.Millisecond)
	}
}

// Ensure arranca lo que falte (08 § Comandos, segunda red). Donde hay guardián, a
// este, aunque el daemon siga vivo: sin él, el puerto está cerrado. Donde no, el
// daemon: por el gestor de servicios si el servicio está instalado (así sigue
// vigilándolo) y, si no, como proceso desacoplado. started = lo ha arrancado.
func Ensure(ctx context.Context, e Env) (started bool, err error) {
	if e.usesGuard() {
		if running, err := GuardRunning(e); err != nil || running {
			return false, err
		}
		if e.Platform == WSL {
			return true, e.Spawn(e.Exe, GuardCommand)
		}
		if fileExists(e.Supervisor()) {
			return true, e.Spawn(e.Supervisor())
		}
	}
	running, err := Running(e)
	if err != nil || running {
		return false, err
	}
	switch e.Platform {
	case MacOS:
		if fileExists(e.plistPath()) && startLaunchd(ctx, e) == nil {
			return true, nil
		}
	case Linux, WSL:
		if fileExists(e.unitPath()) && e.Run(ctx, "systemctl", "--user", "start", unitName) == nil {
			return true, nil
		}
	}
	return true, e.Spawn(e.Exe, "daemon")
}

// daemonEnv quita de env lo que un proceso de fondo no debe heredar del comando que lo
// arranca. El servidor: usa siempre el de config.toml (D217); si no, el heredado le
// seguiría ganando después de un forge login en otro. Y, fuera de desarrollo, la
// configuración de OpenTelemetry: la herramienta que lanza el comando puede llevar la
// que le puso Forge, y Forge se enviaría su telemetría a sí mismo.
func daemonEnv(env []string) []string {
	dev := slices.ContainsFunc(env, func(kv string) bool { return strings.HasPrefix(kv, home.DevEnv+"=") })
	return slices.DeleteFunc(env, func(kv string) bool {
		name, _, _ := strings.Cut(kv, "=")
		name = strings.ToUpper(name) // en Windows no distinguen mayúsculas
		return name == config.ServerURLEnv || !dev && strings.HasPrefix(name, "OTEL_")
	})
}

func fileExists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}
