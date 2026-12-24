package config

import (
	"bytes"
	"os"
	"regexp"
	"strconv"
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/home"
)

// Puertos de telemetría (12-telemetry.md § Seguridad y privacidad).
const (
	// DefaultPort es el mismo en todos los equipos: el ajuste de VS Code viaja de
	// uno a otro.
	DefaultPort = 47318
	// FirstWSLPort es el primero para una distro de WSL: todas comparten 127.0.0.1
	// y, según su red, también con Windows.
	FirstWSLPort = 47319
	// devPort es el de desarrollo, para convivir con un Forge instalado.
	devPort = 47300
)

// TelemetryPort es el puerto de telemetría de este centro: el de config.toml o, si
// no lo dice, el que toca. Lo usan todos los que hablan con el receptor.
func (c Config) TelemetryPort(wsl bool) int {
	switch p := c.Telemetry.Port; {
	case p > 0 && p < 1<<16:
		return p
	case os.Getenv(home.DevEnv) != "":
		return devPort
	case wsl:
		return FirstWSLPort
	}
	return DefaultPort
}

const (
	telemetryTable = "telemetry"
	portKey        = "port"
)

var (
	telemetryHeader = regexp.MustCompile(`^\s*\[\s*telemetry\s*\]\s*(?:#.*)?$`)
	portLine        = regexp.MustCompile(`^(\s*port\s*=\s*)[0-9_]+(.*)$`)
)

// SaveTelemetryPort deja port en [telemetry] de config.toml, sin tocar el resto.
func SaveTelemetryPort(path string, port int) error {
	return save(path, telemetryTable+"."+portKey, func(cfg map[string]any) bool {
		table, ok := cfg[telemetryTable].(map[string]any)
		if !ok {
			table = map[string]any{}
			cfg[telemetryTable] = table
		}
		if table[portKey] == int64(port) {
			return false
		}
		table[portKey] = int64(port)
		return true
	}, func(data []byte) []byte { return withTelemetryPort(data, port) })
}

// withTelemetryPort cambia la clave o la añade: bajo la cabecera de su tabla o, si
// no hay, en una nueva al final.
func withTelemetryPort(data []byte, port int) []byte {
	value, eol := strconv.Itoa(port), "\n"
	if bytes.Contains(data, []byte("\r\n")) {
		eol = "\r\n"
	}
	lines := strings.SplitAfter(string(data), "\n")
	header := -1
	for i, l := range lines {
		text := strings.TrimRight(l, "\r\n")
		if telemetryHeader.MatchString(text) {
			header = i
			continue
		}
		if header < 0 {
			continue
		}
		if tableLine.MatchString(text) {
			break
		}
		if m := portLine.FindStringSubmatch(text); m != nil {
			lines[i] = m[1] + value + m[2] + l[len(text):]
			return []byte(strings.Join(lines, ""))
		}
	}
	entry := portKey + " = " + value + eol
	at := header
	if header < 0 {
		entry = eol + "[" + telemetryTable + "]" + eol + entry
		at = len(lines) - 1
	}
	if !strings.HasSuffix(lines[at], "\n") && lines[at] != "" {
		lines[at] += eol
	}
	lines[at] += entry
	return []byte(strings.Join(lines, ""))
}
