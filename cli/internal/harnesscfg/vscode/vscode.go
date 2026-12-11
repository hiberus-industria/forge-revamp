// Package vscode configura VS Code para que Copilot Chat escriba su
// telemetría OTEL en el centro Forge (08-cli § Configuración de harnesses,
// 04-acl § Copilot en VS Code, D60, D65, D76).
//
// Dos destinos:
//   - los settings de usuario (JSONC): solo el pipeline del extension host,
//     github.copilot.chat.otel.*; nunca chat.agentHost.otel.* (D60, evita el
//     doble conteo con session-store.db y ~/.claude);
//   - en una distro WSL, ~/.vscode-server/server-env-setup: VS Code Server lo
//     ejecuta al arrancar y sus variables COPILOT_OTEL_* tienen precedencia
//     sobre los settings de Windows, que en remoto no se pueden sobrescribir.
//
// Los cambios son mínimos e idempotentes: sin cambios no se escribe nada; con
// cambios, primero una copia de seguridad del original anterior a Forge y
// luego una escritura atómica que conserva los permisos.
package vscode

import (
	"path"
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// Claves de los settings de usuario que deja Forge (scope application).
const (
	KeyEnabled        = "github.copilot.chat.otel.enabled"
	KeyExporterType   = "github.copilot.chat.otel.exporterType"
	KeyOutfile        = "github.copilot.chat.otel.outfile"
	KeyCaptureContent = "github.copilot.chat.otel.captureContent"

	// KeyAgentHostEnabled activa el pipeline del Agent Host. Forge nunca lo
	// escribe; si está a true, Check lo marca (D60: duplicaría el uso de
	// Copilot CLI y del agente Claude).
	KeyAgentHostEnabled = "chat.agentHost.otel.enabled"

	// KeyDisableAIFeatures a true apaga Copilot Chat en VS Code: no hay
	// telemetría que esperar. Forge solo lo lee.
	KeyDisableAIFeatures = "chat.disableAIFeatures"
)

// BackupSuffix es la extensión de la copia de seguridad del original.
const BackupSuffix = textfile.BackupSuffix

// Status es el resultado de comprobar una configuración. Vacío = bien.
type Status struct {
	// Missing son las claves (o el bloque de Forge) que no están.
	Missing []string
	// Different son las que están con otro valor.
	Different []string
	// Forbidden son las que están y no deberían (chat.agentHost.otel.enabled
	// a true, D60). Apply no las toca: lo decide la persona.
	Forbidden []string
	// AIDisabled dice si chat.disableAIFeatures está a true. Solo
	// informativo: no cuenta en OK.
	AIDisabled bool
}

// OK dice si la configuración es la de Forge.
func (s Status) OK() bool {
	return len(s.Missing) == 0 && len(s.Different) == 0 && len(s.Forbidden) == 0
}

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

// OutFile es la ruta absoluta del fichero de telemetría de VS Code en el
// centro Forge (D65), con los separadores de goos: VS Code no expande ~.
func OutFile(goos, forgeHome string) string {
	return join(goos, forgeHome, "telemetry", "vscode", "copilot-chat.jsonl")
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
