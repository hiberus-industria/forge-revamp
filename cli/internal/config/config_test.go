package config

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestResolveServerURL(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "config.toml")

	t.Setenv(ServerURLEnv, "")
	c, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if got := c.ResolveServerURL(); got != DefaultServerURL {
		t.Fatalf("sin fichero ni entorno: %q", got)
	}

	if err := os.WriteFile(path, []byte("# comentario\nserver_url = \"https://forge.example.com/\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	c, err = Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if got := c.ResolveServerURL(); got != "https://forge.example.com" {
		t.Fatalf("config.toml: %q", got)
	}

	t.Setenv(ServerURLEnv, "http://localhost:3000")
	if got := c.ResolveServerURL(); got != "http://localhost:3000" {
		t.Fatalf("el entorno gana: %q", got)
	}
}

func TestLoadInvalid(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.toml")
	if err := os.WriteFile(path, []byte("server_url = \n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(path); err == nil {
		t.Fatal("un config.toml roto debe dar error")
	}
}

func TestPolicyFromConfig(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.toml")
	if err := os.WriteFile(path, []byte("[collectors]\nmalformed_ratio = 0.5\nactive_without_data = \"48h\"\nmalformed_min_records = -3\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	c, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	p := c.Policy()
	if p.MalformedRatio != 0.5 || p.ActiveWithoutData != 48*time.Hour {
		t.Fatalf("policy = %+v", p)
	}
	// Lo que falta o no tiene sentido toma el valor de D104.
	if p.MalformedMin != 20 || p.FutureSkew != time.Hour || p.PausedRetry != time.Hour {
		t.Fatalf("defaults = %+v", p)
	}
}
