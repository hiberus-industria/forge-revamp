// Package textfile edita ficheros de configuración de otros (harnesses,
// shells): lectura que sigue enlaces simbólicos, copia de seguridad de lo que hay sin lo
// de Forge, escritura atómica, vuelta atrás byte a byte y bloques
// marcados de Forge dentro de ficheros de la persona.
package textfile

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
)

// BackupSuffix es la extensión de la copia de seguridad del original.
const BackupSuffix = ".forge-backup"

// File es un fichero de configuración ya leído.
type File struct {
	// Path es la ruta real: si la de la persona es un enlace simbólico (p. ej.
	// dotfiles), se escribe en el fichero al que apunta, sin romper el enlace.
	Path   string
	Data   []byte
	Exists bool
	Perm   fs.FileMode
}

// Load lee un fichero de configuración; si no existe, Exists = false y Perm =
// newPerm (los permisos con los que se creará).
func Load(p string, newPerm fs.FileMode) (File, error) {
	p = follow(p)
	t := File{Path: p, Perm: newPerm}
	info, err := os.Stat(p)
	if errors.Is(err, fs.ErrNotExist) {
		return t, nil
	}
	if err != nil {
		return t, fmt.Errorf("stat %s: %w", p, err)
	}
	if !info.Mode().IsRegular() {
		return t, fmt.Errorf("%s is not a regular file", p)
	}
	data, err := os.ReadFile(p)
	if err != nil {
		return t, fmt.Errorf("read %s: %w", p, err)
	}
	t.Data, t.Exists, t.Perm = data, true, info.Mode().Perm()
	return t, nil
}

// Save guarda un script de shell, con los mismos permisos y con copia de seguridad.
func (t File) Save(data []byte) error {
	if err := t.backup(WithoutBlocks(t.Data), Shell); err != nil {
		return err
	}
	return WriteAtomic(t.Path, data, t.Perm)
}

// backup deja clean, lo que hay sin nada de Forge, como copia de seguridad; nil es que la
// copia no cambia. Así, lo que la persona ha cambiado desde la última copia vuelve al
// desinstalar. Si dice lo mismo que la copia, se queda la que hay: tiene los bytes de la
// persona. Un fichero que creó Forge no tiene copia: así se reconoce.
//
// Solo la lee la persona: el fichero puede tener claves suyas y cerrarse después.
func (t File) backup(clean []byte, f Format) error {
	p := t.Path + BackupSuffix
	if !t.Exists {
		if err := os.Remove(p); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return fmt.Errorf("remove stale backup: %w", err)
		}
		return nil
	}
	original, ok, err := t.original()
	if clean == nil || err != nil {
		return err
	}
	if !bytes.Equal(clean, t.Data) { // con algo de Forge
		if !ok && f.Empty(clean) {
			return nil
		}
		if ok && f.Same(clean, original) {
			clean = original
		}
	}
	return WriteAtomic(p, clean, 0o600)
}

// original es la copia de seguridad.
func (t File) original() (data []byte, ok bool, err error) {
	data, err = os.ReadFile(t.Path + BackupSuffix)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, fmt.Errorf("read backup: %w", err)
	}
	return data, true, nil
}

// Read da un fichero y su copia de seguridad, vacíos si no están.
func Read(p string) (data, original []byte, err error) {
	t, err := Load(p, 0)
	if err != nil {
		return nil, nil, err
	}
	original, _, err = t.original()
	return t.Data, original, err
}

// SyntaxError es un fichero mal escrito. Solo dice dónde: el texto de quien lo lee copia
// trozos del fichero, que puede llevar claves de la persona.
type SyntaxError struct {
	// Format es "JSON" o "TOML".
	Format string
	// Line es la línea del fallo, o 0 si no se sabe.
	Line int
}

func (e *SyntaxError) Error() string {
	if e.Line == 0 {
		return "invalid " + e.Format
	}
	return fmt.Sprintf("invalid %s line %d", e.Format, e.Line)
}

// ErrBusy es que otro programa no para de escribir el fichero.
var ErrBusy = errors.New("file keeps changing")

// attempts son las veces que se vuelve a empezar si otro programa escribe el fichero
// mientras Forge lo cambia: nadie pierde lo suyo.
const attempts = 3

// Edit cambia un fichero de formato f, o lo crea con perm. edit recibe lo que hay y la
// copia de seguridad; devuelve lo que tiene que quedar (next) y lo que hay sin nada de
// Forge (clean), que pasa a ser la copia (nil = no cambia). Si queda igual, no se escribe.
func Edit(p string, perm fs.FileMode, f Format, edit func(data, original []byte) (next, clean []byte, err error)) (changed bool, err error) {
	return rewrite(p, perm, f, func(t File, original []byte, _ bool) (*outcome, error) {
		next, clean, err := edit(t.Data, original)
		if err != nil || bytes.Equal(next, t.Data) {
			return nil, err
		}
		return &outcome{data: next, clean: clean}, nil
	})
}

// Format compara ficheros de un formato.
type Format struct {
	// Same dice si dos dicen lo mismo, aunque cambien los espacios.
	Same func(a, b []byte) bool
	// Empty dice si no dice nada.
	Empty func(data []byte) bool
}

// Undo quita lo de Forge de un fichero. Si undo deja lo mismo que la copia de seguridad,
// vuelve la copia, byte a byte; si no hay copia, lo creó Forge, y vacío se borra.
func Undo(p string, f Format, undo func(data, original []byte) ([]byte, error)) (changed bool, err error) {
	return rewrite(p, 0, f, func(t File, original []byte, backup bool) (*outcome, error) {
		if !t.Exists {
			return nil, nil
		}
		next, err := undo(t.Data, original)
		if err != nil || bytes.Equal(next, t.Data) {
			return nil, err
		}
		if backup && f.Same(next, original) {
			next = original
		}
		return &outcome{data: next, remove: !backup && f.Empty(next)}, nil
	})
}

// Backup guarda la copia de seguridad de un fichero que va a cambiar otro programa, por
// orden de Forge y si no tiene nada suyo. Settle la usa después.
func Backup(p string) error {
	t, err := Load(p, 0)
	if err != nil {
		return err
	}
	return t.backup(t.Data, Format{})
}

// Settle termina de deshacer un fichero del que otro programa ha quitado lo de Forge, como
// Undo: si dice lo mismo que la copia, vuelve la copia; si lo creó Forge y está vacío, se
// borra.
func Settle(p string, f Format) error {
	_, err := rewrite(p, 0, f, func(t File, original []byte, backup bool) (*outcome, error) {
		switch {
		case !t.Exists:
		case !backup && f.Empty(t.Data):
			return &outcome{remove: true}, nil
		case backup && f.Same(t.Data, original) && !bytes.Equal(t.Data, original):
			return &outcome{data: original}, nil
		}
		return nil, nil
	})
	return err
}

// outcome es cómo tiene que quedar un fichero.
type outcome struct {
	data []byte
	// remove: se borra.
	remove bool
	// clean es la copia de seguridad (File.backup).
	clean []byte
}

// beforeReplace corre con todo escrito y antes de la última comprobación. Lo cambian los
// tests, para escribir justo ahí.
var beforeReplace = func() {}

// rewrite lee el fichero y su copia y lo deja como diga plan (nil = igual). Si alguien lo
// cambia entre medias, vuelve a empezar: se mira con todo ya escrito y en disco, justo antes
// de sustituirlo, que es lo único que queda.
func rewrite(p string, perm fs.FileMode, f Format, plan func(t File, original []byte, backup bool) (*outcome, error)) (bool, error) {
	for range attempts {
		t, err := Load(p, perm)
		if err != nil {
			return false, err
		}
		original, backup, err := t.original()
		if err != nil {
			return false, err
		}
		o, err := plan(t, original, backup)
		if err != nil || o == nil {
			return false, err
		}
		if err := t.backup(o.clean, f); err != nil {
			return false, err
		}
		if done, err := t.replace(p, o); done || err != nil {
			return done, err
		}
	}
	return false, fmt.Errorf("%s: %w", p, ErrBusy)
}

// replace deja el fichero como dice o. done = false es que ya no es el que se leyó.
func (t File) replace(p string, o *outcome) (done bool, err error) {
	var tmp string
	if !o.remove {
		if tmp, err = prepare(t.Path, o.data, t.Perm); err != nil {
			return false, err
		}
		defer func() {
			if !done {
				_ = os.Remove(tmp)
			}
		}()
	}
	beforeReplace()
	now, err := Load(p, t.Perm)
	if err != nil {
		return false, err
	}
	if now.Path != t.Path || now.Exists != t.Exists || now.Perm != t.Perm || !bytes.Equal(now.Data, t.Data) {
		return false, nil
	}
	if o.remove {
		if err := os.Remove(t.Path); err != nil {
			return false, fmt.Errorf("remove %s: %w", t.Path, err)
		}
		return true, nil
	}
	if err := os.Rename(tmp, t.Path); err != nil {
		return false, fmt.Errorf("replace %s: %w", t.Path, err)
	}
	return true, nil
}

// follow es el fichero al que lleva p, también si es un enlace a uno que aún no existe.
func follow(p string) string {
	for range 40 { // un ciclo no acaba nunca
		if resolved, err := filepath.EvalSymlinks(p); err == nil {
			return resolved
		}
		target, err := os.Readlink(p)
		if err != nil {
			return p
		}
		if !filepath.IsAbs(target) {
			target = filepath.Join(filepath.Dir(p), target)
		}
		p = target
	}
	return p
}

// WriteAtomic escribe en un temporal del mismo directorio y lo renombra
// sobre p: quien lea p ve el fichero viejo o el nuevo, nunca uno a medias.
func WriteAtomic(p string, data []byte, perm fs.FileMode) error {
	tmp, err := prepare(p, data, perm)
	if err != nil {
		return err
	}
	if err := os.Rename(tmp, p); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("replace %s: %w", p, err)
	}
	return nil
}

// prepare deja en disco, junto a p, el temporal que lo va a sustituir.
func prepare(p string, data []byte, perm fs.FileMode) (_ string, err error) {
	dir := filepath.Dir(p)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", fmt.Errorf("create %s: %w", dir, err)
	}
	f, err := os.CreateTemp(dir, "."+filepath.Base(p)+".forge-tmp-*")
	if err != nil {
		return "", fmt.Errorf("create temp file for %s: %w", p, err)
	}
	tmp := f.Name()
	defer func() {
		if err != nil {
			_ = os.Remove(tmp)
		}
	}()
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		return "", fmt.Errorf("write %s: %w", tmp, err)
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return "", fmt.Errorf("sync %s: %w", tmp, err)
	}
	if err := f.Close(); err != nil {
		return "", fmt.Errorf("close %s: %w", tmp, err)
	}
	if err := os.Chmod(tmp, perm); err != nil {
		return "", fmt.Errorf("chmod %s: %w", tmp, err)
	}
	return tmp, nil
}
