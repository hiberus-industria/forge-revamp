package vscode

import (
	"fmt"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/jsonc"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// El exportador a fichero que ponían versiones anteriores: Copilot Chat escribía su
// telemetría en el centro Forge. En una distro WSL iba en server-env-setup, que VS Code
// Server ejecuta al arrancar. Aquí solo se comprueba, mientras el equipo no pasa a la
// telemetría por el puerto (internal/activation).

// Claves de los settings de usuario que deja Forge (scope application).
const (
	KeyEnabled        = "github.copilot.chat.otel.enabled"
	KeyExporterType   = "github.copilot.chat.otel.exporterType"
	KeyOutfile        = "github.copilot.chat.otel.outfile"
	KeyCaptureContent = "github.copilot.chat.otel.captureContent"

	// KeyAgentHostEnabled activa el pipeline del Agent Host, que con los recolectores
	// duplicaría el uso de Copilot CLI y del agente Claude (D60).
	KeyAgentHostEnabled = "chat.agentHost.otel.enabled"

	// KeyDisableAIFeatures a true apaga Copilot Chat en VS Code: no hay
	// telemetría que esperar. Forge solo lo lee.
	KeyDisableAIFeatures = "chat.disableAIFeatures"
)

// Status es el resultado de comprobar una configuración. Vacío = bien.
type Status struct {
	// Missing son las claves (o el bloque de Forge) que no están.
	Missing []string
	// Different son las que están con otro valor.
	Different []string
	// Forbidden son las que están y no deberían (chat.agentHost.otel.enabled
	// a true, D60). Lo decide la persona.
	Forbidden []string
	// AIDisabled dice si chat.disableAIFeatures está a true. Solo
	// informativo: no cuenta en OK.
	AIDisabled bool
}

// OK dice si la configuración es la de Forge.
func (s Status) OK() bool {
	return len(s.Missing) == 0 && len(s.Different) == 0 && len(s.Forbidden) == 0
}

// OutFile es la ruta absoluta del fichero de telemetría de VS Code en el
// centro Forge (D65), con los separadores de goos: VS Code no expande ~.
func OutFile(goos, forgeHome string) string {
	return join(goos, forgeHome, "telemetry", "vscode", "copilot-chat.jsonl")
}

// setting es una clave con el valor que deja Forge.
type setting struct {
	key   string
	value any
}

// wanted son los settings de Forge.
func wanted(outfile string) []setting {
	return []setting{{KeyEnabled, true}, {KeyExporterType, "file"}, {KeyOutfile, outfile}, {KeyCaptureContent, false}}
}

// CheckSettings compara los settings de usuario (path) con los de Forge. Un
// fichero ausente da todas las claves como Missing.
func CheckSettings(path, outfile string) (Status, error) {
	data, _, err := textfile.Read(path)
	if err != nil {
		return Status{}, err
	}
	d, err := jsonc.Parse(data)
	if err != nil {
		return Status{}, fmt.Errorf("parse VS Code settings %s: %w", path, err)
	}
	var st Status
	for _, s := range wanted(outfile) {
		switch v, found := d.Get(s.key); {
		case !found:
			st.Missing = append(st.Missing, s.key)
		case v != s.value:
			st.Different = append(st.Different, s.key)
		}
	}
	if v, _ := d.Get(KeyAgentHostEnabled); v == true {
		st.Forbidden = append(st.Forbidden, KeyAgentHostEnabled)
	}
	v, _ := d.Get(KeyDisableAIFeatures)
	st.AIDisabled = v == true
	return st, nil
}

// serverEnvBlock es el bloque de Forge para un outfile de la distro. Las
// variables tienen precedencia sobre los settings de Windows, que en remoto
// no se pueden sobrescribir (verificado en Remote-WSL, P1.5); la última línea
// arranca el daemon de la distro al abrir VS Code Remote (P1.6a). Va con la
// ruta absoluta del binario: el PATH de VS Code Server no tiene por qué
// incluir ~/.local/bin.
func serverEnvBlock(outfile, forgeExe string) string {
	exe := textfile.ShellQuote(forgeExe)
	return textfile.ShellMarkers.Start + "\n" +
		"# Lo gestiona Forge (forge doctor --fix lo repara): telemetría de Copilot Chat en el centro Forge.\n" +
		"export COPILOT_OTEL_ENABLED=true\n" +
		"export COPILOT_OTEL_FILE_EXPORTER_PATH=" + textfile.ShellQuote(outfile) + "\n" +
		"export COPILOT_OTEL_CAPTURE_CONTENT=false\n" +
		"[ -x " + exe + " ] && (" + exe + " daemon --ensure >/dev/null 2>&1 &)\n" +
		textfile.ShellMarkers.End + "\n"
}

// CheckServerEnv comprueba que server-env-setup tiene el bloque de Forge
// tal cual. Missing = sin bloque (o sin fichero); Different = bloque editado
// o con otra ruta.
func CheckServerEnv(path, outfile, forgeExe string) (Status, error) {
	data, _, err := textfile.Read(path)
	if err != nil {
		return Status{}, err
	}
	start, end, err := textfile.ShellMarkers.Find(data)
	switch {
	case err != nil:
		return Status{}, fmt.Errorf("VS Code server-env-setup %s: %w", path, err)
	case start < 0:
		return Status{Missing: []string{textfile.ShellMarkers.Start}}, nil
	case string(data[start:end]) != serverEnvBlock(outfile, forgeExe):
		return Status{Different: []string{textfile.ShellMarkers.Start}}, nil
	}
	return Status{}, nil
}
