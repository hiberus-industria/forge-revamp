package receiver

import (
	"errors"
	"fmt"
	"net"
	"os"
	"strconv"
)

// Socket es quién tiene el puerto y cómo lo recibe el receptor
// (12-telemetry.md § El puerto no se cierra nunca).
type Socket string

// Formas de recibir el puerto.
const (
	// Own: lo abre él. Al terminar se cierra: solo para desarrollo y pruebas.
	Own Socket = ""
	// Launchd: descriptor 0 (inetdCompatibility).
	Launchd Socket = "launchd"
	// Systemd: descriptor 3 (LISTEN_FDS).
	Systemd Socket = "systemd"
	// Guard: el puerto lo tiene el guardián, que le pasa las peticiones a uno
	// cualquiera de este equipo. Options.Ready le dice cuál.
	Guard Socket = "guard"
)

// inherited es el descriptor que dejó el sistema. Se conserva mientras viva el
// proceso: si el recolector de basura lo suelta, Go lo cierra, y el binario que
// releva a este se encuentra sin puerto. Cerrar el Listener no lo toca: es una copia.
var inherited *os.File

var errNoSocket = errors.New("systemd did not pass exactly one socket")

func listen(kind Socket, port int) (net.Listener, error) {
	switch kind {
	case Guard:
		return listen(Own, 0)
	case Own:
		l, err := net.Listen("tcp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
		if err != nil {
			return nil, fmt.Errorf("listen: %w", err)
		}
		return l, nil
	case Launchd:
		return inherit(0)
	case Systemd:
		// systemd dice para quién es el descriptor: con un entorno heredado de otro
		// servicio, el 3 sería cualquier cosa.
		if os.Getenv("LISTEN_PID") != strconv.Itoa(os.Getpid()) || os.Getenv("LISTEN_FDS") != "1" {
			return nil, errNoSocket
		}
		return inherit(3)
	}
	return nil, fmt.Errorf("unknown socket kind %q", kind)
}

func inherit(fd uintptr) (net.Listener, error) {
	inherited = os.NewFile(fd, "inherited socket")
	if inherited == nil {
		return nil, fmt.Errorf("descriptor %d is not open", fd)
	}
	l, err := net.FileListener(inherited)
	if err != nil {
		return nil, fmt.Errorf("use descriptor %d: %w", fd, err)
	}
	return l, nil
}
