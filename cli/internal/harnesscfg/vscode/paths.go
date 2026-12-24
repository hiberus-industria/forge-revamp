package vscode

import (
	"path"
	"strings"
)

// SettingsPath es el settings.json de usuario de VS Code en goos: macOS
// ~/Library/Application Support/Code/User, Windows %APPDATA%\Code\User y
// Linux ${XDG_CONFIG_HOME:-~/.config}/Code/User. Función pura (también para
// otro goos que el del proceso).
func SettingsPath(goos, home string, getenv func(string) string) string {
	switch goos {
	case "windows":
		base := env(getenv, "APPDATA")
		if base == "" {
			base = join(goos, home, "AppData", "Roaming")
		}
		return join(goos, base, "Code", "User", "settings.json")
	case "darwin":
		return join(goos, home, "Library", "Application Support", "Code", "User", "settings.json")
	default:
		base := env(getenv, "XDG_CONFIG_HOME")
		if base == "" {
			base = join(goos, home, ".config")
		}
		return join(goos, base, "Code", "User", "settings.json")
	}
}

// ServerEnvSetupPath es ~/.vscode-server/server-env-setup si el proceso
// corre en una distro WSL (linux con WSL_DISTRO_NAME); ok es false fuera de
// WSL. Remote-SSH queda fuera del MVP (D76).
func ServerEnvSetupPath(goos, home string, getenv func(string) string) (string, bool) {
	if goos != "linux" || env(getenv, "WSL_DISTRO_NAME") == "" {
		return "", false
	}
	return join(goos, home, ".vscode-server", "server-env-setup"), true
}

func env(getenv func(string) string, name string) string {
	if getenv == nil {
		return ""
	}
	return getenv(name)
}

// join une rutas con el separador de goos, no con el del proceso.
func join(goos string, parts ...string) string {
	if goos != "windows" {
		return path.Join(parts...)
	}
	out := strings.TrimRight(strings.ReplaceAll(parts[0], "/", `\`), `\`)
	for _, p := range parts[1:] {
		p = strings.Trim(strings.ReplaceAll(p, "/", `\`), `\`)
		if p != "" {
			out += `\` + p
		}
	}
	return out
}
