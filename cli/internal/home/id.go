package home

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
)

// idPath es el id al azar de este centro: con él contesta el receptor, para saber
// si el puerto es de este Forge o de otro del equipo (12-telemetry.md § El puerto).
func (h Home) idPath() string { return filepath.Join(h.State(), "id") }

var validID = regexp.MustCompile(`^[0-9a-f]{32}$`)

// EnsureID devuelve el id de este centro y lo crea si falta. Si dos procesos lo
// crean a la vez, los dos se quedan con el mismo. Necesita que exista State.
func (h Home) EnsureID() (string, error) {
	b, err := os.ReadFile(h.idPath())
	if err == nil && validID.Match(b) {
		return string(b), nil
	}
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return "", fmt.Errorf("read id: %w", err)
	}
	damaged := err == nil
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("create id: %w", err)
	}
	id := hex.EncodeToString(raw)
	tmp, err := os.CreateTemp(h.State(), ".id-*") // 0600
	if err != nil {
		return "", fmt.Errorf("create id: %w", err)
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	_, err = tmp.WriteString(id)
	if err := errors.Join(err, tmp.Sync(), tmp.Close()); err != nil {
		return "", fmt.Errorf("write id: %w", err)
	}
	if damaged {
		if err := os.Rename(tmp.Name(), h.idPath()); err != nil {
			return "", fmt.Errorf("replace id: %w", err)
		}
		return id, nil
	}
	// Link falla si otro proceso lo creó entretanto: vale el suyo.
	if err := os.Link(tmp.Name(), h.idPath()); errors.Is(err, fs.ErrExist) {
		return h.EnsureID()
	} else if err != nil {
		return "", fmt.Errorf("create id: %w", err)
	}
	return id, nil
}
