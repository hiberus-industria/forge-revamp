package tomlkeys

import (
	"errors"
	"math/rand/v2"
	"strings"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/cfgtest"
)

var kvs = []KV{{"exporter", `{ otlp-http = { endpoint = "http://x" } }`}, {"log", "false"}}

func TestSet(t *testing.T) {
	added := "exporter = { otlp-http = { endpoint = \"http://x\" } }\nlog = false\n"
	cases := []struct{ name, in, want string }{
		{"empty", "", "[otel]\n" + added},
		{"no table", "model = \"m\"", "model = \"m\"\n\n[otel]\n" + added},
		{"in the middle", "[otel] # mine\nenvironment = \"dev\"\n\n[z]\na = 1\n", "[otel] # mine\nenvironment = \"dev\"\n" + added + "\n[z]\na = 1\n"},
		{"existing keys", "[otel]\n\"log\" = true # why\nexporter = \"none\"\n", "[otel]\nlog = false\nexporter = { otlp-http = { endpoint = \"http://x\" } }\n"},
		{"crlf", "a = 1\r\n", "a = 1\r\n\r\n[otel]\r\n" + strings.ReplaceAll(added, "\n", "\r\n")},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := Set([]byte(c.in), "otel", kvs)
			if err != nil || string(got) != c.want {
				t.Fatalf("got %q, %v\nwant %q", got, err, c.want)
			}
		})
	}
}

// Una forma que no se entiende no se toca: el resultado no diría lo mismo.
func TestUnsupportedLayouts(t *testing.T) {
	for name, in := range map[string]string{
		"inline table":  `otel = { environment = "dev" }`,
		"dotted keys":   "otel.log = true\n",
		"dotted inside": "[otel]\nexporter.otlp-http.endpoint = \"y\"\n",
		"subtable":      "[otel.exporter.otlp-http]\nendpoint = \"y\"\n",
		"several lines": "[otel]\nlog = [\n  1,\n]\n",
		"other type":    "otel = 1\n",
		"in a string":   "a = \"\"\"\n[otel]\n\"\"\"\n[otel]\nlog = true\n",
	} {
		t.Run(name, func(t *testing.T) {
			if got, err := Set([]byte(in), "otel", kvs); !errors.Is(err, ErrLayout) {
				t.Fatalf("got %q, %v", got, err)
			}
		})
	}
	if _, err := Set([]byte("a = "), "otel", kvs); err == nil {
		t.Fatal("invalid TOML accepted")
	}
}

func TestRestoreUndoesSetInAnyFile(t *testing.T) {
	for seed := range uint64(500) {
		in := cfgtest.TOML(rand.New(rand.NewPCG(seed, 2)), "otel", `log = true`, `exporter = "none"`, `environment = "dev"`)
		next, err := Set([]byte(in), "otel", kvs)
		if err != nil {
			t.Fatalf("seed %d: %v\n%s", seed, err, in)
		}
		if again, err := Set(next, "otel", kvs); err != nil || string(again) != string(next) {
			t.Fatalf("seed %d: not idempotent: %v\n%s", seed, err, again)
		}
		back, err := Restore(next, []byte(in), "otel", []string{"exporter", "log"})
		if err != nil || !Same(back, []byte(in)) {
			t.Fatalf("seed %d: %v\n%s\n---\n%s", seed, err, in, back)
		}
	}
}

// Codex escribe sus tablas después de instalar Forge: al quitar lo de Forge se quedan.
func TestRestoreKeepsWhatCodexAdded(t *testing.T) {
	next, _ := Set([]byte("a = 1\n"), "otel", kvs)
	next = append(next, "\n[mcp_servers.x]\ncommand = \"echo\"\n"...)
	got, err := Restore(next, []byte("a = 1\n"), "otel", []string{"exporter", "log"})
	if err != nil || string(got) != "a = 1\n\n[mcp_servers.x]\ncommand = \"echo\"\n" {
		t.Fatalf("got %q, %v", got, err)
	}
	// Un comentario suyo dentro de la tabla también.
	next, _ = Set(nil, "otel", kvs)
	got, err = Restore(append(next, "# mine\n"...), nil, "otel", []string{"exporter", "log"})
	if err != nil || string(got) != "[otel]\n# mine\n" {
		t.Fatalf("got %q, %v", got, err)
	}
}
