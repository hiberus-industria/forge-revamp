package journal

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sync"
	"time"
)

// Keep son los días que se conserva el diario.
const Keep = 30

// fileName es un fichero del diario: el día UTC en que se escribió y el proceso.
var fileName = regexp.MustCompile(`^(\d{4}-\d{2}-\d{2})\.([a-z]+)\.jsonl$`)

// Writer añade registros al fichero del día de un proceso. Seguro para uso
// concurrente.
type Writer struct {
	dir, process string
	now          func() time.Time
	open         func(path string) (file, error)

	mu  sync.Mutex
	day string
}

// file es lo que Writer necesita de un fichero abierto.
type file interface {
	io.WriterAt
	io.ReaderAt
	io.Closer
	Stat() (fs.FileInfo, error)
	Truncate(size int64) error
	Sync() error
}

// NewWriter crea el Writer de dir/AAAA-MM-DD.<process>.jsonl. No toca el disco.
func NewWriter(dir, process string) *Writer {
	return &Writer{dir: dir, process: process, now: time.Now, open: openFile}
}

// openFile no usa O_APPEND: en Windows no dejaría recortar el fichero. No hace falta,
// porque en cada uno escribe un solo proceso.
func openFile(path string) (file, error) {
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return nil, fmt.Errorf("open journal: %w", err)
	}
	return f, nil
}

// Append guarda lines y vuelve cuando están en el disco: todas o ninguna. Una
// sola escritura y una sola sincronización, por muchas que sean.
//
// El fichero se abre en cada llamada: si alguien lo borra, lo siguiente va a uno
// nuevo y no a uno que ya no se ve. Al lado de la sincronización, no cuesta nada.
func (w *Writer) Append(lines []Line) error {
	if len(lines) == 0 {
		return nil
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	now := w.now().UTC()
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf) // acaba cada registro en un salto de línea
	enc.SetEscapeHTML(false)
	for _, l := range lines {
		l.At = now
		if err := enc.Encode(l); err != nil {
			return fmt.Errorf("encode journal line: %w", err)
		}
	}
	if err := os.MkdirAll(w.dir, 0o755); err != nil {
		return fmt.Errorf("create %s: %w", w.dir, err)
	}
	// El día no retrocede: con el reloj atrasado se sigue en el fichero de antes.
	if day := now.Format(time.DateOnly); day > w.day {
		w.day = day
		w.prune(now)
	}
	return w.write(filepath.Join(w.dir, w.day+"."+w.process+".jsonl"), buf.Bytes())
}

func (w *Writer) write(path string, data []byte) (err error) {
	f, err := w.open(path)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, f.Close()) }()
	st, err := f.Stat()
	if err != nil {
		return fmt.Errorf("stat journal: %w", err)
	}
	size := st.Size()
	if size > 0 {
		last := make([]byte, 1)
		if _, err := f.ReadAt(last, size-1); err != nil {
			return fmt.Errorf("read journal: %w", err)
		}
		if last[0] != '\n' { // un corte de luz a media línea: que no estropee la siguiente
			data = append([]byte{'\n'}, data...)
		}
	}
	if _, err = f.WriteAt(data, size); err == nil {
		err = f.Sync()
	}
	if err != nil {
		// A medias no vale: quien lo envió lo repetirá entero.
		return errors.Join(fmt.Errorf("write journal: %w", err), f.Truncate(size))
	}
	if size == 0 {
		syncDir(w.dir)
	}
	return nil
}

// syncDir deja en el disco el nombre de un fichero recién creado. Windows no
// sabe hacerlo con una carpeta, y no hace falta.
func syncDir(dir string) {
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		_ = d.Close()
	}
}

// prune borra los ficheros de este proceso de más de Keep días, y deja uno más: los días de la
// persona son los de Madrid, y las primeras horas del más antiguo están en el fichero UTC del día
// anterior (forge resync). Solo mira los que
// se llaman como los del diario: en la carpeta hay otros. Un fallo se deja para
// el día siguiente.
func (w *Writer) prune(now time.Time) {
	entries, err := os.ReadDir(w.dir)
	if err != nil {
		return
	}
	oldest := now.AddDate(0, 0, -Keep-1).Format(time.DateOnly)
	for _, e := range entries {
		if m := fileName.FindStringSubmatch(e.Name()); m != nil && m[2] == w.process && m[1] < oldest {
			_ = os.Remove(filepath.Join(w.dir, e.Name()))
		}
	}
}

// writableProbe ocupa más de un bloque: con el disco lleno, un byte aún cabría en
// uno ya reservado.
const writableProbe = 8 << 10

// Writable dice si se puede escribir en el diario ahora mismo (nil = sí).
func (w *Writer) Writable() (err error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if err := os.MkdirAll(w.dir, 0o755); err != nil {
		return fmt.Errorf("create %s: %w", w.dir, err)
	}
	p := filepath.Join(w.dir, "."+w.process+".probe")
	defer func() {
		if rerr := os.Remove(p); rerr != nil && !errors.Is(rerr, fs.ErrNotExist) {
			err = errors.Join(err, rerr)
		}
	}()
	return w.probe(p)
}

func (w *Writer) probe(p string) (err error) {
	f, err := w.open(p)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, f.Close()) }()
	if _, err = f.WriteAt(make([]byte, writableProbe), 0); err == nil {
		err = f.Sync()
	}
	if err != nil {
		return fmt.Errorf("probe journal: %w", err)
	}
	return nil
}
