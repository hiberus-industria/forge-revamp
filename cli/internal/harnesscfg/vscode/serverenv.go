package vscode

import (
	"bytes"
	"fmt"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// markers delimitan el bloque de Forge en server-env-setup. Lo de fuera es de
// la persona y no se toca.
var markers = textfile.ShellMarkers

// blockStart es la marca de inicio del bloque (Status la nombra).
var blockStart = markers.Start

// serverEnvBlock es el bloque de Forge para un outfile de la distro. Las
// variables tienen precedencia sobre los settings de Windows, que en remoto
// no se pueden sobrescribir (verificado en Remote-WSL, P1.5); la última línea
// arranca el daemon de la distro al abrir VS Code Remote (P1.6a). Va con la
// ruta absoluta del binario: el PATH de VS Code Server no tiene por qué
// incluir ~/.local/bin.
func serverEnvBlock(outfile, forgeExe string) string {
	exe := textfile.ShellQuote(forgeExe)
	return markers.Start + "\n" +
		"# Lo gestiona Forge (forge doctor --fix lo repara): telemetría de Copilot Chat en el centro Forge.\n" +
		"export COPILOT_OTEL_ENABLED=true\n" +
		"export COPILOT_OTEL_FILE_EXPORTER_PATH=" + textfile.ShellQuote(outfile) + "\n" +
		"export COPILOT_OTEL_CAPTURE_CONTENT=false\n" +
		"[ -x " + exe + " ] && (" + exe + " daemon --ensure >/dev/null 2>&1 &)\n" +
		markers.End + "\n"
}

// ApplyServerEnv deja el bloque de Forge en server-env-setup (path): lo crea
// al final si no está y lo sustituye si cambió; el resto del fichero se
// conserva. Sin cambios no escribe (changed = false). forgeExe es la ruta
// absoluta del binario forge de la distro.
func ApplyServerEnv(path, outfile, forgeExe string) (changed bool, err error) {
	t, err := textfile.Load(path, 0o644)
	if err != nil {
		return false, err
	}
	next, err := markers.WithBlock(t.Data, serverEnvBlock(outfile, forgeExe))
	if err != nil {
		return false, fmt.Errorf("VS Code server-env-setup %s: %w", t.Path, err)
	}
	if t.Exists && bytes.Equal(next, t.Data) {
		return false, nil
	}
	return true, t.Save(next)
}

// CheckServerEnv comprueba que server-env-setup tiene el bloque de Forge
// tal cual. Missing = sin bloque (o sin fichero); Different = bloque editado
// o con otra ruta.
func CheckServerEnv(path, outfile, forgeExe string) (Status, error) {
	t, err := textfile.Load(path, 0o644)
	if err != nil {
		return Status{}, err
	}
	start, end, err := markers.Find(t.Data)
	if err != nil {
		return Status{}, fmt.Errorf("VS Code server-env-setup %s: %w", t.Path, err)
	}
	switch {
	case start < 0:
		return Status{Missing: []string{markers.Start}}, nil
	case string(t.Data[start:end]) != serverEnvBlock(outfile, forgeExe):
		return Status{Different: []string{markers.Start}}, nil
	}
	return Status{}, nil
}
