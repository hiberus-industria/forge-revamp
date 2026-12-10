package credentials_test

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/credentials"
)

// En Windows el fichero va cifrado con DPAPI (D64): el token no aparece en claro.
func TestCredentialsAreEncryptedOnWindows(t *testing.T) {
	dir := t.TempDir()
	s := store(dir)
	if err := s.Save(credentials.Credentials{AccessToken: "secreto-access", RefreshToken: "secreto-refresh"}); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(dir, "credentials"))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(raw, []byte("secreto")) || bytes.Contains(raw, []byte("accessToken")) {
		t.Fatal("las credenciales están en claro")
	}
	c, err := s.Load()
	if err != nil || c.RefreshToken != "secreto-refresh" {
		t.Fatalf("no se descifran: %+v %v", c, err)
	}
	// Un blob alterado (o de otro usuario) no se descifra: ErrUnreadable.
	raw[len(raw)/2] ^= 0xff
	if err := os.WriteFile(filepath.Join(dir, "credentials"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Load(); err == nil {
		t.Fatal("un blob alterado no debe descifrarse")
	}
}
