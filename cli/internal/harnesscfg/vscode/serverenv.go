package vscode

import (
	"bytes"
	"fmt"
	"strings"
)

// Marcas del bloque de Forge en server-env-setup. Lo de fuera es de la
// persona y no se toca.
const (
	blockStart = "# >>> forge >>>"
	blockEnd   = "# <<< forge <<<"
)

// serverEnvBlock es el bloque de Forge para un outfile de la distro. Las
// variables tienen precedencia sobre los settings de Windows, que en remoto
// no se pueden sobrescribir (verificado en Remote-WSL, P1.5); la última línea
// arranca el daemon de la distro al abrir VS Code Remote (P1.6).
func serverEnvBlock(outfile string) string {
	return blockStart + "\n" +
		"# Lo gestiona Forge (forge doctor --fix lo repara): telemetría de Copilot Chat en el centro Forge.\n" +
		"export COPILOT_OTEL_ENABLED=true\n" +
		"export COPILOT_OTEL_FILE_EXPORTER_PATH=" + shellQuote(outfile) + "\n" +
		"export COPILOT_OTEL_CAPTURE_CONTENT=false\n" +
		"command -v forge >/dev/null 2>&1 && (forge daemon --ensure >/dev/null 2>&1 &)\n" +
		blockEnd + "\n"
}

// shellQuote entrecomilla para sh con comillas simples.
func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// ApplyServerEnv deja el bloque de Forge en server-env-setup (path): lo crea
// al final si no está y lo sustituye si cambió; el resto del fichero se
// conserva. Sin cambios no escribe (changed = false).
func ApplyServerEnv(path, outfile string) (changed bool, err error) {
	t, err := load(path, 0o644)
	if err != nil {
		return false, err
	}
	next, err := withBlock(t.data, serverEnvBlock(outfile))
	if err != nil {
		return false, fmt.Errorf("VS Code server-env-setup %s: %w", t.path, err)
	}
	if t.exists && bytes.Equal(next, t.data) {
		return false, nil
	}
	return true, t.save(next)
}

// CheckServerEnv comprueba que server-env-setup tiene el bloque de Forge
// tal cual. Missing = sin bloque (o sin fichero); Different = bloque editado
// o con otra ruta.
func CheckServerEnv(path, outfile string) (Status, error) {
	t, err := load(path, 0o644)
	if err != nil {
		return Status{}, err
	}
	start, end, err := findBlock(t.data)
	if err != nil {
		return Status{}, fmt.Errorf("VS Code server-env-setup %s: %w", t.path, err)
	}
	switch {
	case start < 0:
		return Status{Missing: []string{blockStart}}, nil
	case string(t.data[start:end]) != serverEnvBlock(outfile):
		return Status{Different: []string{blockStart}}, nil
	}
	return Status{}, nil
}

// withBlock devuelve data con block en lugar del bloque de Forge, o al final
// si no lo hay.
func withBlock(data []byte, block string) ([]byte, error) {
	start, end, err := findBlock(data)
	if err != nil {
		return nil, err
	}
	var out bytes.Buffer
	if start >= 0 {
		out.Write(data[:start])
		out.WriteString(block)
		out.Write(data[end:])
		return out.Bytes(), nil
	}
	out.Write(data)
	if len(data) > 0 && !bytes.HasSuffix(data, []byte("\n")) {
		out.WriteByte('\n')
	}
	out.WriteString(block)
	return out.Bytes(), nil
}

// findBlock da el rango [start, end) del bloque de Forge, incluido el '\n'
// de la marca final; start = -1 si no hay bloque. Una marca sin su pareja es
// un error: no se adivina dónde acaba.
func findBlock(data []byte) (start, end int, err error) {
	start, end = -1, -1
	off := 0
	for _, line := range bytes.SplitAfter(data, []byte("\n")) {
		switch strings.TrimSpace(string(line)) {
		case blockStart:
			if start >= 0 {
				return -1, -1, fmt.Errorf("duplicated %q marker", blockStart)
			}
			start = off
		case blockEnd:
			if start < 0 || end >= 0 {
				return -1, -1, fmt.Errorf("unexpected %q marker", blockEnd)
			}
			end = off + len(line)
		}
		off += len(line)
	}
	if start >= 0 && end < 0 {
		return -1, -1, fmt.Errorf("%q marker without %q", blockStart, blockEnd)
	}
	return start, end, nil
}
