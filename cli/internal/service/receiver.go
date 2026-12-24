package service

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/config"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/receiver"
)

// ErrNoSystemd indica un Linux donde nadie puede guardar el puerto ni arrancar el daemon.
var ErrNoSystemd = errors.New("este Linux no tiene systemd de usuario, y sin él Forge no puede recibir telemetría ni arrancar solo; el daemon arranca con cada comando forge")

// ErrPortBusy indica que el puerto de telemetría lo tiene otro programa, o el Forge de otra
// cuenta del equipo.
var ErrPortBusy = errors.New("otro programa, o el Forge de otra cuenta, usa el puerto de telemetría")

// ReceiverError dice que el daemon quedó instalado, y el receptor no.
type ReceiverError struct{ Err error }

func (e *ReceiverError) Error() string {
	return "Forge no puede recibir telemetría en este equipo: " + e.Err.Error()
}

func (e *ReceiverError) Unwrap() error { return e.Err }

// portError dice a la persona por qué no atiende el puerto y qué puede hacer.
type portError struct {
	text  string
	cause error
}

func (e *portError) Error() string { return e.text }

func (e *portError) Unwrap() error { return e.cause }

// explain pone en palabras de la persona lo que contesta Env.Probe. Son resultados
// esperados, y su texto sale tal cual en forge setup y en forge service install.
func explain(probeErr error, port int) error {
	switch {
	case errors.Is(probeErr, receiver.ErrTaken):
		return fmt.Errorf("%w (%d)", ErrPortBusy, port)
	case errors.Is(probeErr, receiver.ErrSilent):
		return &portError{"el receptor no contesta; mira por qué en ~/forge/logs", probeErr}
	case errors.Is(probeErr, receiver.ErrNotWritable):
		return &portError{"no se puede escribir en ~/forge/telemetry; libera espacio en el disco o revisa los permisos de la carpeta, y seguirá solo", probeErr}
	case errors.Is(probeErr, receiver.ErrClosed):
		return &portError{"no se ha abierto el puerto de telemetría; ejecuta forge setup otra vez", probeErr}
	}
	return probeErr
}

// definition es un fichero del gestor de servicios.
type definition struct{ path, text string }

// portHolder es cómo guarda el puerto el sistema: launchd o systemd.
type portHolder struct {
	mechanism string
	defs      []definition
	// portText es como nombran sus definiciones al puerto.
	portText string
	// enabled dice si arranca con la sesión; enable lo deja así sin tocar el puerto.
	enabled func(ctx context.Context) bool
	enable  func(ctx context.Context) error
	// link es el enlace que crea enable, si crea alguno.
	link string
	// start abre el puerto con las definiciones nuevas; stop lo cierra.
	start func(ctx context.Context) error
	stop  func(ctx context.Context)
}

// canHoldPort dice si el sistema puede guardar el puerto (nil). ErrUnsupported en
// Windows y en WSL sin systemd, donde lo guarda el guardián.
func (e Env) canHoldPort(ctx context.Context) error {
	switch {
	case e.Platform == MacOS, e.Platform == Linux && e.systemdUser(ctx), e.Platform == WSL && e.systemdUser(ctx):
		return nil
	case e.Platform == Linux:
		return ErrNoSystemd
	}
	return fmt.Errorf("%w: receiver", ErrUnsupported)
}

func (e Env) holder(port int) portHolder {
	if e.Platform == MacOS {
		return launchdHolder(e, port)
	}
	return systemdHolder(e, port)
}

// receiverWait es lo que se espera a que el receptor recién instalado conteste.
var receiverWait = 5 * time.Second

// InstallReceiver deja el puerto en manos del sistema y comprueba que atiende. Si
// sus definiciones no cambian y el puerto es suyo, no lo cierra: las herramientas no
// repiten lo que envían entonces.
func InstallReceiver(ctx context.Context, e Env) error {
	if err := e.canHoldPort(ctx); err != nil {
		return err
	}
	port, err := e.choosePort(ctx)
	if err != nil {
		return err
	}
	h := e.holder(port)
	id, err := e.Forge.EnsureID()
	if err != nil {
		return err
	}
	current := h.onDisk()
	err = e.Probe(ctx, port, id)
	ours := err == nil || errors.Is(err, receiver.ErrNotWritable)
	silent := errors.Is(err, receiver.ErrSilent)
	// Nadie escucha. No se prueba a abrirlo: macOS no deja mientras se cierran las últimas
	// conexiones de un receptor recién desinstalado.
	free := errors.Is(err, receiver.ErrClosed)
	if h.upToDate(current) && (ours || silent) {
		// Con el disco lleno, o un receptor atascado o que no arranca, cerrar el puerto
		// no arregla nada y corta lo que espera en su cola: el sistema ya lo relanza.
		if !h.enabled(ctx) {
			if err := h.enable(ctx); err != nil {
				return err
			}
		}
		if silent {
			err = e.waitReceiver(ctx, port, id)
		}
		return explain(err, port)
	}
	// Si el puerto no era ya de este Forge, no se toca nada hasta saber que está libre.
	if !ours && !free && !slices.ContainsFunc(current, h.usesPort) {
		return fmt.Errorf("%w (%d)", ErrPortBusy, port)
	}
	// También si no hay definiciones: alguien pudo borrarlas con el servicio en marcha.
	h.stop(ctx)
	for _, d := range h.defs {
		if err := textfile.WriteAtomic(d.path, []byte(d.text), 0o644); err != nil {
			return err
		}
	}
	startErr := h.start(ctx)
	probeErr := e.waitReceiver(ctx, port, id)
	switch {
	case probeErr == nil:
		return startErr
	case startErr == nil, errors.Is(probeErr, receiver.ErrTaken):
		return explain(probeErr, port)
	}
	return fmt.Errorf("%w (%w)", explain(probeErr, port), startErr)
}

// waitReceiver espera a que el puerto atienda.
func (e Env) waitReceiver(ctx context.Context, port int, id string) error {
	deadline := time.Now().Add(receiverWait)
	for {
		err := e.Probe(ctx, port, id)
		if err == nil || errors.Is(err, receiver.ErrTaken) || time.Now().After(deadline) {
			return err
		}
		select {
		case <-ctx.Done():
			return err
		case <-time.After(100 * time.Millisecond):
		}
	}
}

// UninstallReceiver quita el puerto y para el receptor.
func UninstallReceiver(ctx context.Context, e Env) error {
	if e.Platform == Windows {
		return nil
	}
	port, err := e.telemetryPort()
	if err != nil {
		port = config.DefaultPort // con config.toml roto se desinstala igual
	}
	// Sin mirar si hoy hay systemd, que pudo haberlo al instalar, ni si están las
	// definiciones: borradas a mano, el servicio sigue en marcha.
	h := e.holder(port)
	h.stop(ctx)
	var errs []error
	if h.link != "" {
		errs = append(errs, removeWantsLink(h.link))
	}
	for _, d := range h.defs {
		if err := os.Remove(d.path); err != nil && !errors.Is(err, os.ErrNotExist) {
			errs = append(errs, fmt.Errorf("remove receiver: %w", err))
		}
	}
	if e.Platform != MacOS {
		_ = e.Run(ctx, "systemctl", "--user", "daemon-reload")
	}
	return errors.Join(errs...)
}

// ReceiverStatus es el estado del receptor.
type ReceiverStatus struct {
	Mechanism string
	Port      int
	Installed bool
	// Err es por qué no atiende el puerto (nil = atiende).
	Err error
}

// CheckReceiver describe el receptor. ErrNoSystemd donde nadie guarda el puerto.
func CheckReceiver(ctx context.Context, e Env) (ReceiverStatus, error) {
	herr := e.canHoldPort(ctx)
	if herr != nil && !e.hasGuard() {
		return ReceiverStatus{}, herr
	}
	port, err := e.telemetryPort()
	if err != nil {
		return ReceiverStatus{}, err
	}
	id, err := e.Forge.EnsureID()
	if err != nil {
		return ReceiverStatus{}, err
	}
	st := ReceiverStatus{Port: port, Err: e.Probe(ctx, port, id)}
	if herr != nil { // lo lanza el guardián, que se instala con el servicio
		service, err := Check(ctx, e)
		st.Mechanism, st.Installed = "guardián", service.Installed
		return st, err
	}
	h := e.holder(port)
	st.Mechanism, st.Installed = h.mechanism, h.upToDate(h.onDisk()) && h.enabled(ctx)
	return st, nil
}

// onDisk es el contenido de las definiciones que hay en el disco.
func (h portHolder) onDisk() []string {
	var out []string
	for _, d := range h.defs {
		if b, err := os.ReadFile(d.path); err == nil {
			out = append(out, string(b))
		}
	}
	return out
}

// usesPort dice si una definición es de este mismo puerto.
func (h portHolder) usesPort(definition string) bool {
	return strings.Contains(definition, h.portText)
}

func (h portHolder) upToDate(current []string) bool {
	if len(current) != len(h.defs) {
		return false
	}
	for i, d := range h.defs {
		if current[i] != d.text {
			return false
		}
	}
	return true
}

func (e Env) telemetryPort() (int, error) {
	cfg, err := config.Load(e.Forge.Config())
	if err != nil {
		return 0, err
	}
	return cfg.TelemetryPort(e.Platform == WSL), nil
}

// TelemetryPort es el puerto de telemetría de un centro de este equipo.
func TelemetryPort(h home.Home) (int, error) {
	return Env{Platform: DetectPlatform(), Forge: h}.telemetryPort()
}

// wslPorts son los puertos que se prueban en WSL.
const wslPorts = 100

// choosePort es el puerto con que se instala. En WSL se elige la primera vez, el
// primero libre, y se guarda en config.toml. Si ese fichero se pierde vale el ya
// instalado, que no está libre porque lo tiene Forge: las herramientas apuntan a él.
func (e Env) choosePort(ctx context.Context) (int, error) {
	cfg, err := config.Load(e.Forge.Config())
	if err != nil {
		return 0, err
	}
	port := cfg.TelemetryPort(e.Platform == WSL)
	if cfg.Telemetry.Port != 0 || port != config.FirstWSLPort {
		return port, nil
	}
	current := e.holder(port).onDisk()
	installed := func(p int) bool {
		// Con el guardián no hay definiciones: se le pregunta al que lo tiene.
		return slices.ContainsFunc(current, e.holder(p).usesPort) || !e.PortFree(p) && e.ours(ctx, p)
	}
	for _, usable := range []func(int) bool{installed, e.PortFree} {
		for p := port; p < port+wslPorts; p++ {
			if usable(p) {
				return p, config.SaveTelemetryPort(e.Forge.Config(), p)
			}
		}
	}
	return 0, fmt.Errorf("%w (%d a %d)", ErrPortBusy, port, port+wslPorts-1)
}

// portFree dice si nadie tiene el puerto. En WSL ve también los de las demás distros
// en marcha: comparten la red.
func portFree(port int) bool {
	l, err := net.Listen("tcp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	if err != nil {
		return false
	}
	return l.Close() == nil
}
