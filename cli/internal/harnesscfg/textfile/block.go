package textfile

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// Markers delimitan el bloque de Forge dentro de un fichero de la persona
// (p. ej. "# >>> forge >>>"). Lo de fuera del bloque no se toca.
type Markers struct {
	Start, End string
}

// Bloques de Forge en scripts de shell. Los dos pueden ir en el mismo fichero.
var (
	// ShellMarkers son las del arranque de Forge.
	ShellMarkers = Markers{Start: "# >>> forge >>>", End: "# <<< forge <<<"}
	// CopilotMarkers son las de la variable de Copilot CLI.
	CopilotMarkers = Markers{Start: "# >>> forge copilot >>>", End: "# <<< forge copilot <<<"}
)

// WithoutBlocks es un fichero sin ningún bloque de Forge; nil si alguno está a medias.
func WithoutBlocks(data []byte) []byte {
	out := bytes.Clone(data)
	for _, m := range []Markers{ShellMarkers, CopilotMarkers} {
		var err error
		if out, err = m.WithoutBlock(out); err != nil {
			return nil
		}
	}
	return out
}

// Shell compara scripts de shell.
var Shell = Format{Same: sameLines, Empty: func(data []byte) bool { return sameLines(data, nil) }}

// sameLines dice si dos ficheros son iguales salvo el salto de línea final, que añade
// WithBlock si falta.
func sameLines(a, b []byte) bool {
	return bytes.Equal(bytes.TrimRight(a, "\r\n"), bytes.TrimRight(b, "\r\n"))
}

// ShellFile es un fichero de arranque del shell.
type ShellFile struct {
	Path string
	// Fish: tiene su propia sintaxis.
	Fish bool
}

// ShellFiles son los ficheros de arranque del shell de la persona donde Forge pone sus
// bloques (08-cli.md § Servicio sin administrador): .profile, que se crea si falta, los
// demás que existan y, si usa fish, uno propio en su conf.d. home es su home y config, su
// carpeta de configuración (~/.config).
func ShellFiles(home, config string) []ShellFile {
	out := []ShellFile{{Path: filepath.Join(home, ".profile")}}
	for _, n := range []string{".bash_profile", ".bashrc", ".zshrc"} {
		if p := filepath.Join(home, n); exists(p) {
			out = append(out, ShellFile{Path: p})
		}
	}
	if dir := filepath.Join(config, "fish", "conf.d"); exists(dir) {
		out = append(out, ShellFile{Path: filepath.Join(dir, "forge.fish"), Fish: true})
	}
	return out
}

func exists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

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

// FishQuote entrecomilla para fish con comillas simples.
func FishQuote(s string) string {
	return "'" + strings.NewReplacer(`\`, `\\`, "'", `\'`).Replace(s) + "'"
}

// ShellQuote entrecomilla para sh con comillas simples.
func ShellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}
