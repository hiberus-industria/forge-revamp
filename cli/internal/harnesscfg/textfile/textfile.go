// Package textfile edita ficheros de configuración de otros (harnesses,
// shells): lectura que sigue enlaces simbólicos, copia de seguridad del
// original anterior a Forge, escritura atómica y bloques marcados de Forge
// dentro de ficheros de la persona.
package textfile

import (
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
	// path es la ruta real: si la de la persona es un enlace simbólico (p. ej.
	// dotfiles), se escribe en el fichero al que apunta, sin romper el enlace.
	Path   string
	Data   []byte
	Exists bool
	Perm   fs.FileMode
}

// Load lee un fichero de configuración; si no existe, Exists = false y Perm =
// newPerm (los permisos con los que se creará).
func Load(p string, newPerm fs.FileMode) (File, error) {
	if resolved, err := filepath.EvalSymlinks(p); err == nil {
		p = resolved
	}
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

// Save guarda data: copia de seguridad del original (solo la primera vez:
// guarda el anterior a Forge) y escritura atómica con los mismos permisos.
func (t File) Save(data []byte) error {
	if t.Exists {
		if err := backup(t.Path+BackupSuffix, t.Data, t.Perm); err != nil {
			return err
		}
	}
	return WriteAtomic(t.Path, data, t.Perm)
}

func backup(p string, data []byte, perm fs.FileMode) error {
	f, err := os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_EXCL, perm)
	if errors.Is(err, fs.ErrExist) {
		return nil // ya hay una: es la del original anterior a Forge
	}
	if err != nil {
		return fmt.Errorf("create backup %s: %w", p, err)
	}
	_, err = f.Write(data)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return errors.Join(fmt.Errorf("write backup %s: %w", p, err), os.Remove(p))
	}
	return nil
}

// WriteAtomic escribe en un temporal del mismo directorio y lo renombra
// sobre p: quien lea p ve el fichero viejo o el nuevo, nunca uno a medias.
func WriteAtomic(p string, data []byte, perm fs.FileMode) (err error) {
	dir := filepath.Dir(p)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("create %s: %w", dir, err)
	}
	f, err := os.CreateTemp(dir, "."+filepath.Base(p)+".forge-tmp-*")
	if err != nil {
		return fmt.Errorf("create temp file for %s: %w", p, err)
	}
	tmp := f.Name()
	defer func() {
		if err != nil {
			_ = os.Remove(tmp)
		}
	}()
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		return fmt.Errorf("write %s: %w", tmp, err)
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return fmt.Errorf("sync %s: %w", tmp, err)
	}
	if err := f.Close(); err != nil {
		return fmt.Errorf("close %s: %w", tmp, err)
	}
	if err := os.Chmod(tmp, perm); err != nil {
		return fmt.Errorf("chmod %s: %w", tmp, err)
	}
	if err := os.Rename(tmp, p); err != nil {
		return fmt.Errorf("replace %s: %w", p, err)
	}
	return nil
}
