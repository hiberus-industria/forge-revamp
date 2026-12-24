package config

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/home"
)

func TestTelemetryPort(t *testing.T) {
	for _, tc := range []struct {
		name, toml, dev string
		wsl             bool
		want            int
	}{
		{name: "por defecto", want: 47318},
		{name: "en WSL, sin elegir", wsl: true, want: 47319},
		{name: "desarrollo", dev: "/x", wsl: true, want: 47300},
		{name: "el de config.toml gana", toml: "[telemetry]\nport = 50000\n", dev: "/x", wsl: true, want: 50000},
		{name: "imposible", toml: "[telemetry]\nport = 70000\n", want: 47318},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv(home.DevEnv, tc.dev)
			path := filepath.Join(t.TempDir(), "config.toml")
			if err := os.WriteFile(path, []byte(tc.toml), 0o600); err != nil {
				t.Fatal(err)
			}
			c, err := Load(path)
			if err != nil {
				t.Fatal(err)
			}
			if got := c.TelemetryPort(tc.wsl); got != tc.want {
				t.Fatalf("port = %d, want %d", got, tc.want)
			}
		})
	}
}

func TestSaveTelemetryPortKeepsTheRestOfTheFile(t *testing.T) {
	for name, tc := range map[string]struct{ before, after string }{
		"sin tabla":          {"# mío\nserver_url = \"x\"\n\n[collectors]\nfuture_skew = \"2h\"\n", "# mío\nserver_url = \"x\"\n\n[collectors]\nfuture_skew = \"2h\"\n\n[telemetry]\nport = 47321\n"},
		"sin salto final":    {"# mío", "# mío\n\n[telemetry]\nport = 47321\n"},
		"con otro valor":     {"[telemetry] # aquí\nmissing_calls_after = \"24h\"\n  port = 47_318 # el de antes\n[x]\nport = 1\n", "[telemetry] # aquí\nmissing_calls_after = \"24h\"\n  port = 47321 # el de antes\n[x]\nport = 1\n"},
		"tabla sin la clave": {"[telemetry]\nmissing_calls_after = \"24h\"\n[x]\nport = 1\n", "[telemetry]\nport = 47321\nmissing_calls_after = \"24h\"\n[x]\nport = 1\n"},
		"cabecera al final":  {"[telemetry]", "[telemetry]\nport = 47321\n"},
		"saltos de Windows":  {"[telemetry]\r\nport = 1\r\n", "[telemetry]\r\nport = 47321\r\n"},
		"vacío":              {"", "\n[telemetry]\nport = 47321\n"},
	} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "config.toml")
			if err := os.WriteFile(path, []byte(tc.before), 0o600); err != nil {
				t.Fatal(err)
			}
			for range 2 { // la segunda vez no cambia nada
				if err := SaveTelemetryPort(path, 47321); err != nil {
					t.Fatal(err)
				}
				if got, _ := os.ReadFile(path); string(got) != tc.after {
					t.Fatalf("queda:\n%q\nesperaba:\n%q", got, tc.after)
				}
			}
		})
	}
	// Lo que no se sabe editar se queda como estaba.
	path := filepath.Join(t.TempDir(), "config.toml")
	const inline = "telemetry = { port = 1 }\n"
	if err := os.WriteFile(path, []byte(inline), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := SaveTelemetryPort(path, 47321); err == nil {
		t.Error("esperaba error")
	}
	if got, _ := os.ReadFile(path); string(got) != inline {
		t.Errorf("cambió a %q", got)
	}
}
