// Package logfile escribe los logs del daemon, del receptor y del guardián en
// ~/forge/logs con rotación diaria (08 § Centro Forge): un fichero por día,
// <nombre>-AAAA-MM-DD.log, y se borran los de más de Keep días.
package logfile

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// Keep son los días de logs que se conservan.
const Keep = 7

// Writer es un io.Writer que cambia de fichero al cambiar el día (local).
// Seguro para uso concurrente.
type Writer struct {
	dir, name string
	now       func() time.Time

	mu   sync.Mutex
	day  string
	file *os.File
}

// New crea un Writer de dir/<name>-AAAA-MM-DD.log. No abre nada hasta el
// primer Write.
func New(dir, name string) *Writer {
	return &Writer{dir: dir, name: name, now: time.Now}
}

// Write escribe p en el fichero del día.
func (w *Writer) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	day := w.now().Format(time.DateOnly)
	if w.file == nil || day != w.day {
		if err := w.rotate(day); err != nil {
			return 0, err
		}
	}
	n, err := w.file.Write(p)
	if err != nil {
		return n, fmt.Errorf("write log: %w", err)
	}
	return n, nil
}

// Close cierra el fichero abierto.
func (w *Writer) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.file == nil {
		return nil
	}
	err := w.file.Close()
	w.file = nil
	if err != nil {
		return fmt.Errorf("close log: %w", err)
	}
	return nil
}

func (w *Writer) rotate(day string) error {
	if w.file != nil {
		_ = w.file.Close()
		w.file = nil
	}
	if err := os.MkdirAll(w.dir, 0o755); err != nil {
		return fmt.Errorf("create %s: %w", w.dir, err)
	}
	p := filepath.Join(w.dir, w.name+"-"+day+".log")
	f, err := os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o644)
	if err != nil {
		return fmt.Errorf("open log %s: %w", p, err)
	}
	w.file, w.day = f, day
	w.prune()
	return nil
}

// prune borra los ficheros de este nombre salvo los Keep más recientes. Los
// nombres llevan la fecha ISO: el orden alfabético es el cronológico.
func (w *Writer) prune() {
	matches, err := filepath.Glob(filepath.Join(w.dir, w.name+"-????-??-??.log"))
	if err != nil || len(matches) <= Keep {
		return
	}
	sort.Strings(matches)
	for _, m := range matches[:len(matches)-Keep] {
		if !strings.HasSuffix(m, w.day+".log") {
			_ = os.Remove(m)
		}
	}
}
