// Package control avisa al daemon, al receptor y al guardián de que deben
// reiniciarse (forge update, 08 § Actualización; forge login y forge setup, si
// cambia el servidor) o pararse (forge uninstall).
//
// Cada señal es un fichero en ~/forge/state/ con un valor único. Un proceso
// anota el valor que había al arrancar y reacciona cuando cambia: así nadie
// borra la señal (la ven todos) y una señal vieja
// no afecta a un proceso que arranca después.
package control

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"runtime"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
	"github.com/hiberus-industria/forge/cli/internal/home"
)

// Kind es el tipo de señal.
type Kind string

// Señales.
const (
	// Restart: terminar limpio y volver, con el binario y el servidor vigentes.
	Restart Kind = "restart"
	// Stop: terminar limpio y no volver (el guardián tampoco relanza).
	Stop Kind = "stop"
)

func path(h home.Home, k Kind) string {
	if k == Stop {
		return h.StopSignal()
	}
	return h.RestartSignal()
}

// Send emite la señal k.
func Send(h home.Home, k Kind) error {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return fmt.Errorf("signal %s: %w", k, err)
	}
	v := time.Now().UTC().Format(time.RFC3339Nano) + " " + hex.EncodeToString(b) + "\n"
	if err := write(path(h, k), []byte(v)); err != nil {
		return fmt.Errorf("signal %s: %w", k, err)
	}
	return nil
}

// write sustituye un fichero de estado. En Windows el renombrado falla si otro proceso
// lo está leyendo en ese instante: se reintenta un momento.
func write(path string, b []byte) error {
	var err error
	for range 10 {
		if err = textfile.WriteAtomic(path, b, 0o600); err == nil || runtime.GOOS != "windows" {
			return err
		}
		time.Sleep(50 * time.Millisecond)
	}
	return err
}

// Watcher detecta las señales emitidas después de crearlo. Check no cambia
// nada: se puede llamar desde varias goroutines.
type Watcher struct {
	h    home.Home
	base map[Kind]string
}

// NewWatcher anota el valor actual de las señales.
func NewWatcher(h home.Home) *Watcher {
	w := &Watcher{h: h, base: map[Kind]string{}}
	for _, k := range []Kind{Stop, Restart} {
		w.base[k] = read(path(h, k))
	}
	return w
}

// Check devuelve la señal recibida, si la hay. Stop gana a Restart.
func (w *Watcher) Check() (Kind, bool) {
	for _, k := range []Kind{Stop, Restart} {
		if v := read(path(w.h, k)); v != "" && v != w.base[k] {
			return k, true
		}
	}
	return "", false
}

// Wait comprueba cada every hasta recibir una señal o hasta que done se
// cierre (ok = false).
func (w *Watcher) Wait(done <-chan struct{}, every time.Duration) (Kind, bool) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		if k, ok := w.Check(); ok {
			return k, true
		}
		select {
		case <-done:
			return "", false
		case <-t.C:
		}
	}
}

// read da el contenido de la señal; "" si no existe o no se puede leer (un
// fallo pasajero se vuelve a mirar en la siguiente comprobación).
func read(p string) string {
	b, err := os.ReadFile(p)
	if err != nil {
		return ""
	}
	return string(b)
}

// DaemonInfo es lo que el daemon deja en state/daemon.json al arrancar.
type DaemonInfo struct {
	PID       int       `json:"pid"`
	Version   string    `json:"version"`
	Server    string    `json:"server"` // al que envía: lo lee solo al arrancar
	StartedAt time.Time `json:"startedAt"`
}

// WriteDaemonInfo la escribe el daemon al tomar su lock.
func WriteDaemonInfo(h home.Home, info DaemonInfo) error { return writeInfo(h.DaemonInfo(), info) }

// ReceiverInfo es lo que el receptor deja en state/receiver.json al arrancar.
type ReceiverInfo struct {
	PID       int       `json:"pid"`
	Version   string    `json:"version"`
	StartedAt time.Time `json:"startedAt"`
}

// WriteReceiverInfo la escribe el receptor al tomar su lock.
func WriteReceiverInfo(h home.Home, info ReceiverInfo) error {
	return writeInfo(h.ReceiverInfo(), info)
}

func writeInfo(path string, info any) error {
	b, err := json.Marshal(info)
	if err != nil {
		return fmt.Errorf("encode %s: %w", path, err)
	}
	return write(path, b)
}

// ReadDaemonInfo lee la del último daemon que arrancó (ok = false si no hay).
func ReadDaemonInfo(h home.Home) (DaemonInfo, bool, error) {
	b, err := os.ReadFile(h.DaemonInfo())
	if errors.Is(err, fs.ErrNotExist) {
		return DaemonInfo{}, false, nil
	}
	if err != nil {
		return DaemonInfo{}, false, fmt.Errorf("read daemon info: %w", err)
	}
	var info DaemonInfo
	if err := json.Unmarshal(b, &info); err != nil {
		return DaemonInfo{}, false, fmt.Errorf("decode daemon info: %w", err)
	}
	return info, true, nil
}
