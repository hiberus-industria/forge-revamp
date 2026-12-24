// Package config lee ~/forge/config.toml (08 § Centro Forge).
package config

import (
	"errors"
	"fmt"
	"io/fs"
	"strings"
	"time"

	"github.com/BurntSushi/toml"

	"github.com/hiberus-industria/forge/cli/internal/collect"
)

// DefaultServerURL es el servidor de Forge de Hiberus.
const DefaultServerURL = "https://forge.devhi.com.es"

// ServerURLEnv cambia el servidor (desarrollo con Aspire, pruebas).
const ServerURLEnv = "FORGE_SERVER_URL"

// Config son las claves de config.toml. Las que falten toman su valor por defecto.
type Config struct {
	ServerURL  string     `toml:"server_url"`
	Collectors Collectors `toml:"collectors"`
	Telemetry  Telemetry  `toml:"telemetry"`
}

// Telemetry es [telemetry] en config.toml.
type Telemetry struct {
	// Port es el puerto en el que este equipo recibe la telemetría.
	Port int `toml:"port"`
}

// Collectors son los umbrales de D104 ([collectors] en config.toml). Los que
// falten toman el valor de collect.DefaultPolicy.
type Collectors struct {
	MalformedRatio    *float64       `toml:"malformed_ratio"`
	MalformedMin      *int           `toml:"malformed_min_records"`
	ActiveWithoutData *time.Duration `toml:"active_without_data"`
	FutureSkew        *time.Duration `toml:"future_skew"`
	PausedRetry       *time.Duration `toml:"paused_retry"`
}

// Policy combina los umbrales de config.toml con los de D104.
func (c Config) Policy() collect.Policy {
	p := collect.DefaultPolicy()
	k := c.Collectors
	if k.MalformedRatio != nil && *k.MalformedRatio > 0 && *k.MalformedRatio <= 1 {
		p.MalformedRatio = *k.MalformedRatio
	}
	if k.MalformedMin != nil && *k.MalformedMin > 0 {
		p.MalformedMin = *k.MalformedMin
	}
	for _, d := range []struct {
		src *time.Duration
		dst *time.Duration
	}{
		{k.ActiveWithoutData, &p.ActiveWithoutData},
		{k.FutureSkew, &p.FutureSkew},
		{k.PausedRetry, &p.PausedRetry},
	} {
		if d.src != nil && *d.src > 0 {
			*d.dst = *d.src
		}
	}
	return p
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
	for _, v := range []string{ServerFromEnv(), c.ServerURL, DefaultServerURL} {
		if v = strings.TrimSpace(v); v != "" {
			return strings.TrimRight(v, "/")
		}
	}
	return DefaultServerURL
}
