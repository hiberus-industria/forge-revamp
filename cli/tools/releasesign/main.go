// Command releasesign firma checksums.txt de una release del CLI (D131): lo
// usa el workflow cli-release tras GoReleaser. La clave privada llega por el
// secreto FORGE_RELEASE_SIGNING_KEY (semilla ed25519 de 32 bytes en base64)
// y nunca toca el disco. Escribe <fichero>.sig (firma en base64) y comprueba
// la firma con la clave pública embebida en el CLI: si el secreto no es la
// pareja de esa clave, falla en vez de publicar una release que ningún forge
// instalado aceptaría.
//
//	FORGE_RELEASE_SIGNING_KEY=… go run ./tools/releasesign dist/checksums.txt
package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/update"
)

// keyEnv es la variable con la semilla de la clave privada.
const keyEnv = "FORGE_RELEASE_SIGNING_KEY"

func main() {
	if err := run(os.Args[1:], os.Getenv(keyEnv)); err != nil {
		fmt.Fprintln(os.Stderr, "releasesign:", err)
		os.Exit(1)
	}
}

func run(args []string, keyB64 string) error {
	if len(args) != 1 {
		return errors.New("uso: releasesign <checksums.txt>")
	}
	key, err := privateKey(keyB64)
	if err != nil {
		return err
	}
	data, err := os.ReadFile(args[0])
	if err != nil {
		return fmt.Errorf("read %s: %w", args[0], err)
	}
	sig := update.Sign(key, data)
	if !update.Verify(update.PublicKey(), data, sig) {
		return fmt.Errorf("%s no es la pareja de la clave pública del CLI (internal/update/key.go)", keyEnv)
	}
	out := args[0] + ".sig"
	if err := os.WriteFile(out, sig, 0o644); err != nil {
		return fmt.Errorf("write %s: %w", out, err)
	}
	fmt.Println("firmado:", out)
	return nil
}

// privateKey admite la semilla (32 bytes) o la clave privada completa (64).
func privateKey(b64 string) (ed25519.PrivateKey, error) {
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(b64))
	if err != nil {
		return nil, fmt.Errorf("%s no es base64: %w", keyEnv, err)
	}
	switch len(raw) {
	case ed25519.SeedSize:
		return ed25519.NewKeyFromSeed(raw), nil
	case ed25519.PrivateKeySize:
		return ed25519.PrivateKey(raw), nil
	case 0:
		return nil, fmt.Errorf("falta %s", keyEnv)
	}
	return nil, fmt.Errorf("%s: %d bytes, se esperaban %d o %d", keyEnv, len(raw), ed25519.SeedSize, ed25519.PrivateKeySize)
}
