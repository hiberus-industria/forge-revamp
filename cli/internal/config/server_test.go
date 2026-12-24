package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSaveServerURLKeepsTheRestOfTheFile(t *testing.T) {
	const url = "https://forge.example.com"
	for name, tc := range map[string]struct{ before, after string }{
		"línea comentada de fábrica": {
			"# Configuración.\n\n# Servidor.\n# server_url = \"https://forge.devhi.com.es\"\n\n# Umbrales.\n# [collectors]\n",
			"# Configuración.\n\n# Servidor.\n# server_url = \"https://forge.devhi.com.es\"\nserver_url = \"https://forge.example.com\"\n\n# Umbrales.\n# [collectors]\n",
		},
		"con valor, comentario y tablas": {
			"# mío\n  server_url = 'http://localhost:3000' # pruebas\notra = 1\n\n[collectors]\nfuture_skew = \"2h\" # margen\n\n[telemetry]\nport = 47318\n",
			"# mío\n  server_url = \"https://forge.example.com\" # pruebas\notra = 1\n\n[collectors]\nfuture_skew = \"2h\" # margen\n\n[telemetry]\nport = 47318\n",
		},
		"solo tablas, una con la misma clave": {
			"[otra]\nserver_url = \"https://no.tocar\"\n",
			"server_url = \"https://forge.example.com\"\n[otra]\nserver_url = \"https://no.tocar\"\n",
		},
		"saltos de Windows": {
			"# server_url = \"x\"\r\n[telemetry]\r\nport = 1\r\n",
			"# server_url = \"x\"\r\nserver_url = \"https://forge.example.com\"\r\n[telemetry]\r\nport = 1\r\n",
		},
		"sin salto final": {"# server_url = \"x\"", "# server_url = \"x\"\nserver_url = \"https://forge.example.com\"\n"},
		"vacío":           {"", "server_url = \"https://forge.example.com\"\n"},
	} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "config.toml")
			if err := os.WriteFile(path, []byte(tc.before), 0o600); err != nil {
				t.Fatal(err)
			}
			// La segunda vez no cambia nada.
			for range 2 {
				if err := SaveServerURL(path, url); err != nil {
					t.Fatal(err)
				}
				got, err := os.ReadFile(path)
				if err != nil {
					t.Fatal(err)
				}
				if string(got) != tc.after {
					t.Fatalf("queda:\n%q\nesperaba:\n%q", got, tc.after)
				}
			}
			c, err := Load(path)
			if err != nil || c.ServerURL != url {
				t.Fatalf("server_url = %q, %v", c.ServerURL, err)
			}
		})
	}
}

func TestSaveServerURLDoesNotRewriteTheSameServer(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.toml")
	const same = "server_url = \"https://forge.example.com/\"\n"
	if err := os.WriteFile(path, []byte(same), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := SaveServerURL(path, "https://forge.example.com"); err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(path); string(got) != same {
		t.Fatalf("reescrito: %q", got)
	}
}

// Lo que no se sabe editar da error y el fichero se queda como estaba.
func TestSaveServerURLLeavesWhatItCannotEdit(t *testing.T) {
	for name, content := range map[string]string{
		"valor de varias líneas": "server_url = \"\"\"\nhttps://a\"\"\"\n",
		"TOML roto":              "server_url = \n",
	} {
		path := filepath.Join(t.TempDir(), "config.toml")
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := SaveServerURL(path, "https://forge.example.com"); err == nil {
			t.Errorf("%s: esperaba error", name)
		}
		if got, _ := os.ReadFile(path); string(got) != content {
			t.Errorf("%s: cambió a %q", name, got)
		}
	}
}
