package config

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"reflect"
	"regexp"
	"strconv"
	"strings"

	"github.com/BurntSushi/toml"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

const serverKey = "server_url"

var (
	// serverLine es la clave con un valor de una línea; lo que siga (un
	// comentario, un \r) se conserva.
	serverLine = regexp.MustCompile(`^(\s*(?:server_url|"server_url"|'server_url')\s*=\s*)(?:"(?:[^"\\]|\\.)*"|'[^']*')(.*)$`)
	// serverHint es la línea comentada que trae el config.toml de fábrica.
	serverHint = regexp.MustCompile(`^\s*#\s*server_url\s*=`)
	tableLine  = regexp.MustCompile(`^\s*\[`)
)

// ServerFromEnv devuelve el servidor de FORGE_SERVER_URL, sin barra final; "" si no está.
func ServerFromEnv() string {
	return strings.TrimRight(strings.TrimSpace(os.Getenv(ServerURLEnv)), "/")
}

// SaveServerURL deja url en server_url de config.toml (D217) sin tocar el resto
// del fichero: comentarios, tablas y claves que este CLI no conoce. Si ya es
// ese, no escribe.
func SaveServerURL(path, url string) error {
	f, err := textfile.Load(path, 0o644)
	if err != nil {
		return err
	}
	var before map[string]any
	if err := toml.Unmarshal(f.Data, &before); err != nil {
		return fmt.Errorf("read %s: %w", path, err)
	}
	if cur, ok := before[serverKey].(string); ok && strings.TrimRight(strings.TrimSpace(cur), "/") == url {
		return nil
	}
	next := withServerURL(f.Data, url)
	// Se relee el resultado: si el fichero tiene una forma que la edición por
	// líneas no entiende, se queda como estaba.
	if before == nil {
		before = map[string]any{}
	}
	before[serverKey] = url
	var after map[string]any
	if err := toml.Unmarshal(next, &after); err != nil {
		return fmt.Errorf("set %s in %s: %w", serverKey, path, err)
	}
	if !reflect.DeepEqual(before, after) {
		return fmt.Errorf("set %s in %s: %w", serverKey, path, errUnsupportedLayout)
	}
	return textfile.WriteAtomic(f.Path, next, f.Perm)
}

var errUnsupportedLayout = errors.New("unsupported file layout, edit it by hand")

// withServerURL cambia el valor de la clave o la añade: debajo de su línea
// comentada o, si no está, al principio, donde ninguna tabla se la queda.
func withServerURL(data []byte, url string) []byte {
	value := strconv.Quote(url)
	lines := strings.Split(string(data), "\n")
	insertAt := 0
	for i, l := range lines {
		if tableLine.MatchString(l) {
			break
		}
		if m := serverLine.FindStringSubmatch(l); m != nil {
			lines[i] = m[1] + value + m[2]
			return []byte(strings.Join(lines, "\n"))
		}
		if serverHint.MatchString(l) {
			insertAt = i + 1
		}
	}
	line := serverKey + " = " + value
	if bytes.Contains(data, []byte("\r\n")) {
		line += "\r"
	}
	if insertAt == len(lines) { // la línea comentada es la última y no acaba en salto
		return []byte(strings.Join(append(lines, line), "\n") + "\n")
	}
	lines = append(lines[:insertAt], append([]string{line}, lines[insertAt:]...)...)
	return []byte(strings.Join(lines, "\n"))
}
