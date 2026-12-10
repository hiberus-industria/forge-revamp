// Package config lee ~/forge/config.toml (08 § Centro Forge).
package config

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"strings"

	"github.com/BurntSushi/toml"
)

// DefaultServerURL es el servidor de Forge de Hiberus.
const DefaultServerURL = "https://forge.devhi.com.es"

// ServerURLEnv cambia el servidor (desarrollo con Aspire, pruebas).
const ServerURLEnv = "FORGE_SERVER_URL"

// Config son las claves de config.toml. Las que falten toman su valor por defecto.
type Config struct {
	ServerURL string `toml:"server_url"`
}

// Load lee config.toml. Si no existe, devuelve la configuración vacía.
func Load(path string) (Config, error) {
	var c Config
	_, err := toml.DecodeFile(path, &c)
	if errors.Is(err, fs.ErrNotExist) {
		return Config{}, nil
	}
	if err != nil {
		return Config{}, fmt.Errorf("read %s: %w", path, err)
	}
	return c, nil
}

// ResolveServerURL resuelve el servidor: FORGE_SERVER_URL, después server_url de
// config.toml y, si no hay ninguna, el de Hiberus. Sin barra final.
func (c Config) ResolveServerURL() string {
	for _, v := range []string{os.Getenv(ServerURLEnv), c.ServerURL, DefaultServerURL} {
		if v = strings.TrimSpace(v); v != "" {
			return strings.TrimRight(v, "/")
		}
	}
	return DefaultServerURL
}
