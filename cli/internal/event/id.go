package event

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
)

// Separator une las partes de origen de un eventId (U+001F, D110).
const Separator = "\x1f"

// ErrMalformedPart indica que una parte contiene el separador: el registro de
// origen se trata como malformado (D104), nunca se escapa ni se corrige.
var ErrMalformedPart = errors.New("event id part contains the \\x1f separator")

// ErrNoParts indica que no se han dado partes (la primera es siempre tool.kind).
var ErrNoParts = errors.New("event id needs at least one part")

// ID calcula el eventId determinista de un consumo (D110):
// "sha256:" + hex en minúsculas de sha256 sobre los bytes UTF-8 de las partes
// unidas por \x1f. La primera parte es tool.kind; los enteros se pasan en
// decimal sin ceros a la izquierda (strconv.FormatInt). Cambiar esta fórmula
// es cambiar el contrato: un resync duplicaría lo ya enviado.
func ID(parts ...string) (string, error) {
	if len(parts) == 0 {
		return "", ErrNoParts
	}
	for i, p := range parts {
		if strings.Contains(p, Separator) {
			return "", fmt.Errorf("part %d: %w", i, ErrMalformedPart)
		}
	}
	sum := sha256.Sum256([]byte(strings.Join(parts, Separator)))
	return "sha256:" + hex.EncodeToString(sum[:]), nil
}
