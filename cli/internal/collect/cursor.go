package collect

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"time"
)

// Cursor es dónde se quedó un recolector. Es común a todos: un cursor por
// fichero (fuentes JSONL que crecen) y uno por marca de tiempo (bases de datos
// con fecha de creación). El ejecutor lo guarda en state.db como JSON y solo
// cuando la pasada se acepta (D104).
type Cursor struct {
	// Files va por ruta absoluta (solo vive en el equipo).
	Files map[string]FileCursor `json:"files,omitempty"`
	// Time es la marca de tiempo más reciente leída.
	Time time.Time `json:"time,omitzero"`
}

// FileCursor es la posición en un fichero que crece por el final.
type FileCursor struct {
	// Offset es el byte siguiente al último '\n' procesado.
	Offset int64 `json:"offset"`
	// Size es el tamaño del fichero al leerlo.
	Size int64 `json:"size"`
	// ID es la identidad del fichero (dispositivo, inodo y fecha de creación, o
	// volumen e índice en Windows). Si cambia, es otro fichero con el mismo
	// nombre.
	ID string `json:"id"`
	// State es estado propio del parser que debe sobrevivir entre pasadas
	// (p. ej. un mensaje de la persona leído cuya respuesta aún no se ha
	// escrito). Opaco para el ejecutor; se descarta si el fichero se relee
	// desde 0. Solo estructura e ids, nunca contenido.
	State json.RawMessage `json:"state,omitempty"`
}

// Clone copia el cursor para que un recolector lo modifique sin tocar el leído.
func (c Cursor) Clone() Cursor {
	return Cursor{Files: maps.Clone(c.Files), Time: c.Time}
}

// File devuelve el cursor de un fichero (cero si no se ha leído nunca).
func (c Cursor) File(path string) FileCursor { return c.Files[path] }

// SetFile guarda el cursor de un fichero.
func (c *Cursor) SetFile(path string, fc FileCursor) {
	if c.Files == nil {
		c.Files = map[string]FileCursor{}
	}
	c.Files[path] = fc
}

// KeepFiles olvida los ficheros que ya no existen en la fuente.
func (c *Cursor) KeepFiles(exists func(path string) bool) {
	maps.DeleteFunc(c.Files, func(p string, _ FileCursor) bool { return !exists(p) })
}

// TimeFrom es desde cuándo leer una fuente con marca de tiempo: el cursor
// menos window (para recoger filas que se completan tarde; la cola y el
// servidor deduplican por eventId), nunca antes de since.
func (c Cursor) TimeFrom(since time.Time, window time.Duration) time.Time {
	if c.Time.IsZero() {
		return since
	}
	from := c.Time.Add(-window)
	if from.Before(since) {
		return since
	}
	return from
}

// AdvanceTime mueve el cursor de tiempo si t es posterior.
func (c *Cursor) AdvanceTime(t time.Time) {
	if t.After(c.Time) {
		c.Time = t.UTC()
	}
}

// ReadLines lee las líneas completas de path a partir de prev y llama a fn con
// cada una, sin el '\n'. Si el fichero encogió o es otro (cambió su
// identidad), relee desde 0. Una última línea sin '\n' no se procesa: aún se
// está escribiendo. Devuelve el cursor tras el último '\n' procesado; si fn
// falla, el error se devuelve y el cursor no sirve.
func ReadLines(path string, prev FileCursor, fn func(line []byte) error) (FileCursor, error) {
	return ReadLinesWith(path, prev, statelessParser(fn))
}

// LineParser es un parser de líneas con estado entre pasadas.
type LineParser interface {
	// Begin recibe el estado guardado; nil si el fichero se lee desde 0.
	Begin(state json.RawMessage) error
	// Line procesa una línea completa, sin el '\n'.
	Line(line []byte) error
	// End devuelve el estado que se guarda con el cursor.
	End() (json.RawMessage, error)
}

type statelessParser func(line []byte) error

func (statelessParser) Begin(json.RawMessage) error   { return nil }
func (f statelessParser) Line(line []byte) error      { return f(line) }
func (statelessParser) End() (json.RawMessage, error) { return nil, nil }

// ReadLinesWith es ReadLines para un parser con estado: el estado de prev
// llega a Begin si se sigue por donde se quedó, y el de End se guarda en el
// cursor devuelto.
func ReadLinesWith(path string, prev FileCursor, p LineParser) (FileCursor, error) {
	f, err := os.Open(path)
	if err != nil {
		return prev, fmt.Errorf("open source file: %w", err)
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	if err != nil {
		return prev, fmt.Errorf("stat source file: %w", err)
	}
	id, err := fileID(f, info)
	if err != nil {
		return prev, err
	}
	start, state := prev.Offset, prev.State
	if prev.ID != id || info.Size() < prev.Offset {
		start, state = 0, nil
	}
	if err := p.Begin(state); err != nil {
		return prev, err
	}
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return prev, fmt.Errorf("seek source file: %w", err)
	}
	r := bufio.NewReaderSize(f, 64*1024)
	offset := start
	for {
		line, err := r.ReadBytes('\n')
		if errors.Is(err, io.EOF) {
			break // lo que quede sin '\n' se lee en otra pasada
		}
		if err != nil {
			return prev, fmt.Errorf("read source file: %w", err)
		}
		offset += int64(len(line))
		if err := p.Line(bytes.TrimRight(line, "\r\n")); err != nil {
			return prev, err
		}
	}
	end, err := p.End()
	if err != nil {
		return prev, err
	}
	return FileCursor{Offset: offset, Size: info.Size(), ID: id, State: end}, nil
}
