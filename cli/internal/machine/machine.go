// Package machine identifica el equipo sin exponer su id (D123): el servidor
// solo recibe sha256(id de máquina del SO), nunca el id en claro.
package machine

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"runtime"
	"strings"
)

// ErrNoMachineID indica que el SO no da un id de máquina estable.
var ErrNoMachineID = errors.New("no machine id")

// Hash es sha256 en hexadecimal del id de máquina del SO.
func Hash() (string, error) {
	id, err := osID()
	if err != nil {
		return "", err
	}
	return HashOf(id)
}

// HashOf normaliza un id de máquina y devuelve su sha256 en hexadecimal.
func HashOf(id string) (string, error) {
	id = strings.ToLower(strings.TrimSpace(id))
	if id == "" {
		return "", ErrNoMachineID
	}
	sum := sha256.Sum256([]byte(id))
	return hex.EncodeToString(sum[:]), nil
}

// Label es la etiqueta legible del dispositivo: el nombre del equipo.
func Label() string {
	if h, err := os.Hostname(); err == nil && strings.TrimSpace(h) != "" {
		return strings.TrimSpace(h)
	}
	return runtime.GOOS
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
