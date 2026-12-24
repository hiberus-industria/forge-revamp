package translate

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/journal"
	"github.com/hiberus-industria/forge/cli/internal/translate/signals"
)

// CopilotFile es el fichero que escribe Copilot CLI, en la carpeta del diario. Con la
// variable que se lo dice, también escribe ahí la extensión de Copilot de VS Code.
const CopilotFile = "copilot-cli.jsonl"

const (
	// copilotFileCursor es su clave en cursors.
	copilotFileCursor = "copilot_file"
	// copilotIdle es lo que tiene que llevar sin nada nuevo para vaciarlo.
	copilotIdle = 5 * time.Minute
	// importBudget es lo que puede durar una lectura: el resto, en la pasada siguiente.
	importBudget = passBudget / 2
	// importBytes es lo que se lee, como mucho y sin partir una línea, antes de guardarlo.
	importBytes = 8 << 20
	// tailBytes es lo que se mira para saber si el fichero sigue siendo el que se leyó.
	tailBytes = 4 << 10
)

// copilotFile pasa el fichero al diario, con la misma lista blanca que el receptor, y lo
// vacía. Puede llevar texto en claro (12-telemetry.md § Seguridad y privacidad): nada de
// lo que se lee va en un error.
type copilotFile struct {
	path    string
	db      *sql.DB
	journal *journal.Writer
	idle    time.Duration
	budget  time.Duration
	batch   int64
	now     func() time.Time
	// beforeTruncate se llama justo antes de vaciar (tests).
	beforeTruncate func()
}

func newCopilotFile(e Env, idle time.Duration) *copilotFile {
	return &copilotFile{
		path: filepath.Join(e.Dir, CopilotFile), db: e.DB, journal: e.Journal, idle: idle, budget: importBudget, batch: importBytes, now: time.Now,
	}
}

// Import pasa al diario lo nuevo del fichero de Copilot CLI.
func (t *copilotTranslator) Import(ctx context.Context, e Env) error {
	return newCopilotFile(e, t.idle).read(ctx)
}

// filePosition es hasta dónde se ha leído.
type filePosition struct {
	Offset int64 `json:"offset"`
	// Tail resume lo que hay justo antes de Offset. Si cambia, o el fichero es más corto, es
	// otro, o lo han vaciado: se lee desde el principio, porque repetir no duplica.
	Tail string `json:"tail,omitempty"`
	// Rest es lo que ocupa, detrás de Offset, una línea sin acabar.
	Rest int64 `json:"rest,omitempty"`
	// Fresh es cuándo llegó lo último, sin contar las métricas: con la sesión abierta se
	// escriben solas, aunque nadie la use. Es la hora de Forge y no la del fichero, que ellas
	// también cambian.
	Fresh time.Time `json:"fresh,omitzero"`
}

func (f *copilotFile) read(ctx context.Context) (err error) {
	var pos filePosition
	if _, err := loadCursor(ctx, f.db, copilotFileCursor, &pos, &struct{}{}); err != nil {
		return err
	}
	file, err := os.Open(f.path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("open copilot file: %w", err)
	}
	broken, err := f.copy(ctx, file, &pos)
	if err = errors.Join(err, file.Close()); err == nil {
		var emptied bool
		if emptied, err = f.empty(pos); emptied && pos.Rest > 0 { // nadie iba a acabarla
			broken++
		}
	}
	if broken > 0 {
		err = errors.Join(err, fmt.Errorf("%d lines of the copilot file cannot be read", broken))
	}
	return err
}

// copy lleva al diario lo que falta por leer, y devuelve cuántas líneas no se entienden.
// Primero escribe en el diario y luego guarda la posición: un corte entre las dos cosas
// repite registros, que tienen la misma clave.
func (f *copilotFile) copy(ctx context.Context, file *os.File, pos *filePosition) (broken int, err error) {
	info, err := file.Stat()
	if err != nil {
		return 0, fmt.Errorf("stat copilot file: %w", err)
	}
	size := info.Size() // lo que se escriba mientras tanto, en la pasada siguiente
	if tail, err := tailOf(file, pos.Offset); err != nil || tail != pos.Tail {
		*pos = filePosition{}
	}
	r := bufio.NewReader(io.NewSectionReader(file, pos.Offset, size-pos.Offset))
	for start := time.Now(); ; {
		c, err := f.next(r)
		if err != nil {
			return broken, err
		}
		if c.size == 0 {
			return broken, f.unfinished(ctx, pos, size-pos.Offset)
		}
		if err := f.journal.Append(c.lines); err != nil {
			return broken, fmt.Errorf("copy copilot signals: %w", err)
		}
		next := filePosition{Offset: pos.Offset + c.size, Fresh: pos.Fresh}
		if c.fresh {
			next.Fresh = f.now().UTC()
		}
		if next.Tail, err = tailOf(file, next.Offset); err != nil {
			return broken, fmt.Errorf("read copilot file: %w", err)
		}
		if err := f.save(ctx, pos, next); err != nil {
			return broken, err
		}
		broken += c.broken
		if time.Since(start) > f.budget {
			return broken, nil
		}
	}
}

// unfinished apunta lo que queda detrás de la última línea entera. Si cambia, es que
// alguien la está escribiendo.
func (f *copilotFile) unfinished(ctx context.Context, pos *filePosition, rest int64) error {
	if rest == pos.Rest {
		return nil
	}
	next := *pos
	next.Rest = rest
	if rest > 0 {
		next.Fresh = f.now().UTC()
	}
	return f.save(ctx, pos, next)
}

func (f *copilotFile) save(ctx context.Context, pos *filePosition, next filePosition) error {
	if err := saveCursor(ctx, f.db, copilotFileCursor, next, struct{}{}, f.now()); err != nil {
		return err
	}
	*pos = next
	return nil
}

// chunk es un lote de líneas enteras.
type chunk struct {
	// lines son los registros que se guardan.
	lines []journal.Line
	// size es lo que ocupaban todas, y broken, las que no se entienden.
	size   int64
	broken int
	// fresh: alguna no era una métrica.
	fresh bool
}

// next lee un lote. La última línea, si aún se está escribiendo, se deja.
func (f *copilotFile) next(r *bufio.Reader) (c chunk, err error) {
	for c.size < f.batch {
		b, err := r.ReadBytes('\n')
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return chunk{}, fmt.Errorf("read copilot file: %w", err)
		}
		c.size += int64(len(b))
		raw, metric, ok := copilotSpan(b)
		c.fresh = c.fresh || !metric
		if !ok {
			c.broken++
			continue
		}
		if l, ok := signals.Filter(signals.Tools(), raw); ok {
			l.Origin = journal.File
			c.lines = append(c.lines, l)
		}
	}
	return c, nil
}

// empty vacía el fichero si está leído entero y lleva un rato sin nada nuevo. Copilot sigue
// escribiendo en él desde el principio, también con la sesión abierta. Lo que escriba entre
// la comprobación y el vaciado se pierde: no hay forma de evitarlo (D187). La posición no
// hace falta cambiarla: lo que se escriba después no tiene delante lo mismo (Tail).
func (f *copilotFile) empty(pos filePosition) (done bool, err error) {
	if f.now().Sub(pos.Fresh) < f.idle {
		return false, nil
	}
	// Abierto: en Windows, el tamaño de un fichero que otro escribe solo es seguro así.
	file, err := os.OpenFile(f.path, os.O_WRONLY, 0)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("empty copilot file: %w", err)
	}
	defer func() { err = errors.Join(err, file.Close()) }()
	info, err := file.Stat()
	if err != nil {
		return false, fmt.Errorf("stat copilot file: %w", err)
	}
	if info.Size() == 0 || info.Size() != pos.Offset+pos.Rest {
		return false, nil
	}
	if f.beforeTruncate != nil {
		f.beforeTruncate()
	}
	if err := file.Truncate(0); err != nil {
		return false, fmt.Errorf("empty copilot file: %w", err)
	}
	return true, nil
}

// tailOf resume los bytes que hay justo antes de offset: cada línea lleva sus ids, así que
// no se repite en otro fichero. Es un resumen porque pueden ser texto de la persona.
func tailOf(file io.ReaderAt, offset int64) (string, error) {
	if offset == 0 {
		return "", nil
	}
	b := make([]byte, min(offset, tailBytes))
	if _, err := file.ReadAt(b, offset-int64(len(b))); err != nil {
		return "", err //nolint:wrapcheck // lo envuelve quien llama
	}
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:]), nil
}

// copilotSpan lee una línea del fichero. No es OTLP: cada una es un span, un log o una
// métrica, con los atributos como un objeto. Solo interesan los spans; lo demás sale sin
// nada que la lista blanca reconozca. ok = false: no es JSON, y no se dice por qué porque el
// error podría repetir texto.
func copilotSpan(b []byte) (raw signals.Raw, metric, ok bool) {
	var s struct {
		Type   string `json:"type"`         // Copilot CLI
		Scopes []any  `json:"scopeMetrics"` // solo en las métricas de la extensión de VS Code
		Name   string `json:"name"`
		Trace  string `json:"traceId"`
		Span   string `json:"spanId"`
		Parent string `json:"parentSpanId"` // Copilot CLI
		// ParentContext es lo mismo, en la extensión de VS Code.
		ParentContext struct {
			Span string `json:"spanId"`
		} `json:"parentSpanContext"`
		Start    []json.Number  `json:"startTime"`
		End      []json.Number  `json:"endTime"`
		Attrs    map[string]any `json:"attributes"`
		Resource struct {
			Attrs map[string]any `json:"attributes"`
		} `json:"resource"`
	}
	d := json.NewDecoder(bytes.NewReader(b))
	d.UseNumber()
	// Un campo con otra forma no quita los demás.
	var other *json.UnmarshalTypeError
	if err := d.Decode(&s); err != nil && !errors.As(err, &other) {
		return signals.Raw{}, false, len(bytes.TrimSpace(b)) == 0
	}
	if s.Trace == "" || s.Span == "" {
		return signals.Raw{}, s.Type == "metric" || s.Scopes != nil, true
	}
	if s.Parent == "" {
		s.Parent = s.ParentContext.Span
	}
	return signals.Raw{
		Signal: signals.Span, Name: s.Name, Trace: s.Trace, Span: s.Span, Parent: s.Parent,
		Start: pairTime(s.Start), End: pairTime(s.End), Res: s.Resource.Attrs, Attrs: s.Attrs,
	}, false, true
}

// pairTime es una hora en [segundos, nanosegundos]. Una con más de cuatro cifras de año no
// es una hora, y el diario no podría escribirla: pararía a todas las demás.
func pairTime(p []json.Number) time.Time {
	if len(p) != 2 {
		return time.Time{}
	}
	sec, err1 := p[0].Int64()
	nsec, err2 := p[1].Int64()
	if err1 != nil || err2 != nil || sec <= 0 {
		return time.Time{}
	}
	t := time.Unix(sec, nsec).UTC()
	if t.Year() > 9999 {
		return time.Time{}
	}
	return t
}
