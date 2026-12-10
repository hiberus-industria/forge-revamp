package textfile

import (
	"bytes"
	"fmt"
	"strings"
)

// Markers delimitan el bloque de Forge dentro de un fichero de la persona
// (p. ej. "# >>> forge >>>"). Lo de fuera del bloque no se toca.
type Markers struct {
	Start, End string
}

// ShellMarkers son las marcas de los bloques de Forge en scripts de shell.
var ShellMarkers = Markers{Start: "# >>> forge >>>", End: "# <<< forge <<<"}

// WithBlock devuelve data con block en lugar del bloque de Forge, o al final
// si no lo hay. block incluye sus marcas y acaba en '\n'.
func (m Markers) WithBlock(data []byte, block string) ([]byte, error) {
	start, end, err := m.Find(data)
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

// WithoutBlock devuelve data sin el bloque de Forge (igual si no lo hay).
func (m Markers) WithoutBlock(data []byte) ([]byte, error) {
	start, end, err := m.Find(data)
	if err != nil || start < 0 {
		return data, err
	}
	out := append([]byte{}, data[:start]...)
	return append(out, data[end:]...), nil
}

// Find da el rango [start, end) del bloque de Forge, incluido el '\n' de la
// marca final; start = -1 si no hay bloque. Una marca sin su pareja es un
// error: no se adivina dónde acaba.
func (m Markers) Find(data []byte) (start, end int, err error) {
	start, end = -1, -1
	off := 0
	for _, line := range bytes.SplitAfter(data, []byte("\n")) {
		switch strings.TrimSpace(string(line)) {
		case m.Start:
			if start >= 0 {
				return -1, -1, fmt.Errorf("duplicated %q marker", m.Start)
			}
			start = off
		case m.End:
			if start < 0 || end >= 0 {
				return -1, -1, fmt.Errorf("unexpected %q marker", m.End)
			}
			end = off + len(line)
		}
		off += len(line)
	}
	if start >= 0 && end < 0 {
		return -1, -1, fmt.Errorf("%q marker without %q", m.Start, m.End)
	}
	return start, end, nil
}

// ShellQuote entrecomilla para sh con comillas simples.
func ShellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}
