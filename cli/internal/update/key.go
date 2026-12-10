package update

import (
	"crypto/ed25519"
	"encoding/base64"
)

// publicKeyB64 es la clave pública ed25519 con la que la release firma
// checksums.txt (F117). La privada (semilla de 32 bytes en base64) vive solo
// en el secreto FORGE_RELEASE_SIGNING_KEY de GitHub Actions (P1.7), nunca en
// el repositorio. Cambiarla exige publicar antes un CLI con la nueva: los
// instalados solo aceptan esta. Es var solo para que la prueba de extremo a
// extremo compile binarios con una clave de prueba (-ldflags -X).
var publicKeyB64 = "JNpOSKQl8hUIOBOtQUMmWTiQTWHUoPuDKofoC43U4s8="

// PublicKey es la clave pública de las releases de Forge.
func PublicKey() ed25519.PublicKey {
	k, err := base64.StdEncoding.DecodeString(publicKeyB64)
	if err != nil || len(k) != ed25519.PublicKeySize {
		panic("update: invalid embedded release public key") // invariante del build
	}
	return k
}
