package journal

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"time"
)

// Position es hasta dónde se ha leído cada fichero del diario, por su nombre. Una
// por fichero y no una sola: los de varios procesos crecen a la vez.
type Position map[string]int64

// Reader recorre los registros del diario que aún no se han leído. Solo ve líneas
// enteras: la que otro proceso está escribiendo queda para la lectura siguiente.
//
//	r := journal.NewReader(dir, pos, time.Time{})
//	defer r.Close()
//	for r.Next() { … r.Line() … }
//	if err := r.Err(); err != nil { … }
//	pos = r.Position()
type Reader struct {
	dir    string
	pos    Position
	files  []string // los que quedan por leer
	name   string   // el abierto
	file   *os.File
	buf    *bufio.Reader
	line   Line
	broken int
	err    error
}

// NewReader lee desde pos. Con since (el inicio de un día, para volver a leer
// desde él) solo abre los ficheros desde el día anterior: quien lee filtra después
// por la hora de cada registro.
func NewReader(dir string, pos Position, since time.Time) *Reader {
	r := &Reader{dir: dir, pos: Position{}}
	entries, err := os.ReadDir(dir) // ordenados por nombre, y así por día
	if errors.Is(err, os.ErrNotExist) {
		return r
	}
	if err != nil {
		r.err = fmt.Errorf("read journal folder: %w", err)
		return r
	}
	first := ""
	if !since.IsZero() {
		first = since.UTC().AddDate(0, 0, -1).Format(time.DateOnly)
	}
	for _, e := range entries {
		m := fileName.FindStringSubmatch(e.Name())
		if m == nil {
			continue
		}
		if p, ok := pos[e.Name()]; ok { // las de ficheros ya podados se olvidan
			r.pos[e.Name()] = p
		}
		if m[1] >= first {
			r.files = append(r.files, e.Name())
		}
	}
	return r
}

// Only deja solo los ficheros que escribe un proceso.
func (r *Reader) Only(process string) *Reader {
	r.files = slices.DeleteFunc(r.files, func(name string) bool { return fileName.FindStringSubmatch(name)[2] != process })
	return r
}

// Next avanza al registro siguiente; false al acabar o si hay un error (Err).
func (r *Reader) Next() bool {
	for r.err == nil {
		if r.file == nil {
			if len(r.files) == 0 {
				return false
			}
			r.name, r.files = r.files[0], r.files[1:]
			r.err = r.openFile()
			continue
		}
		b, err := r.buf.ReadBytes('\n')
		if errors.Is(err, io.EOF) {
			r.closeFile()
			continue
		}
		if err != nil {
			r.err = fmt.Errorf("read journal: %w", err)
			return false
		}
		r.pos[r.name] += int64(len(b))
		if b = bytes.TrimSpace(b); len(b) == 0 {
			continue
		}
		if r.line, err = Decode(b); err != nil {
			r.broken++
			continue
		}
		return true
	}
	return false
}

// Decode lee un registro del diario, con sus números tal como llegaron.
func Decode(b []byte) (Line, error) {
	var l Line
	d := json.NewDecoder(bytes.NewReader(b))
	d.UseNumber()
	if err := d.Decode(&l); err != nil {
		return Line{}, fmt.Errorf("decode journal line: %w", err)
	}
	return l, nil
}

// openFile abre r.name en su posición. Si esta no cae tras un salto de línea, el
// fichero no es el que se leyó: se empieza de cero, porque repetir no duplica.
func (r *Reader) openFile() error {
	f, err := os.Open(filepath.Join(r.dir, r.name))
	if errors.Is(err, os.ErrNotExist) { // podado entretanto
		delete(r.pos, r.name)
		return nil
	}
	if err != nil {
		return fmt.Errorf("open journal: %w", err)
	}
	if p := r.pos[r.name]; p > 0 {
		last := make([]byte, 1)
		if _, err := f.ReadAt(last, p-1); err != nil || last[0] != '\n' {
			r.pos[r.name] = 0
		}
	}
	if _, err := f.Seek(r.pos[r.name], io.SeekStart); err != nil {
		return errors.Join(fmt.Errorf("seek journal: %w", err), f.Close())
	}
	r.file, r.buf = f, bufio.NewReader(f)
	return nil
}

func (r *Reader) closeFile() {
	if r.file != nil {
		_ = r.file.Close()
		r.file = nil
	}
}

// Line es el registro actual.
func (r *Reader) Line() Line { return r.line }

// Position es hasta dónde se ha leído, con el registro actual incluido.
func (r *Reader) Position() Position { return maps.Clone(r.pos) }

// Broken son las líneas que no se entienden, que se saltan.
func (r *Reader) Broken() int { return r.broken }

// Err es el error que paró la lectura, si lo hubo.
func (r *Reader) Err() error { return r.err }

// Close cierra el fichero abierto.
func (r *Reader) Close() { r.closeFile() }
