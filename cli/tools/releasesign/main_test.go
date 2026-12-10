package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRejectsKeyThatIsNotThePairOfTheEmbeddedPublicKey(t *testing.T) {
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	f := filepath.Join(t.TempDir(), "checksums.txt")
	if err := os.WriteFile(f, []byte("abc  forge_1.0.0_linux_amd64.tar.gz\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	err = run([]string{f}, base64.StdEncoding.EncodeToString(priv.Seed()))
	if err == nil || !strings.Contains(err.Error(), "no es la pareja") {
		t.Fatalf("err = %v", err)
	}
	if _, err := os.Stat(f + ".sig"); !os.IsNotExist(err) {
		t.Fatal("no debe escribir la firma")
	}
}

func TestKeyFormats(t *testing.T) {
	_, priv, _ := ed25519.GenerateKey(rand.Reader)
	for _, k := range []string{base64.StdEncoding.EncodeToString(priv.Seed()), base64.StdEncoding.EncodeToString(priv)} {
		got, err := privateKey(k)
		if err != nil || !got.Equal(priv) {
			t.Fatalf("privateKey: %v", err)
		}
	}
	for _, bad := range []string{"", "no-base64!", base64.StdEncoding.EncodeToString([]byte("corta"))} {
		if _, err := privateKey(bad); err == nil {
			t.Fatalf("privateKey(%q) sin error", bad)
		}
	}
}
