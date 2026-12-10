package service

import (
	"errors"
	"fmt"

	"github.com/gofrs/flock"
)

// ErrLocked indica que otro proceso ya tiene el lock.
var ErrLocked = errors.New("lock held by another process")

// Lock retiene un lockfile mientras vive el proceso que lo tomó (el SO lo
// suelta si el proceso muere, sin ficheros huérfanos).
type Lock struct{ f *flock.Flock }

// TryLock toma el lock sin esperar. ErrLocked si otro lo tiene.
func TryLock(path string) (*Lock, error) {
	f := flock.New(path, flock.SetPermissions(0o600))
	ok, err := f.TryLock()
	if err != nil {
		return nil, fmt.Errorf("lock %s: %w", path, err)
	}
	if !ok {
		return nil, ErrLocked
	}
	return &Lock{f: f}, nil
}

// Unlock suelta el lock.
func (l *Lock) Unlock() error {
	if err := l.f.Unlock(); err != nil {
		return fmt.Errorf("unlock %s: %w", l.f.Path(), err)
	}
	return nil
}

// Held dice si otro proceso tiene el lock. Es barato (un intento sin
// esperar): lo usa --ensure en cada comando.
func Held(path string) (bool, error) {
	l, err := TryLock(path)
	if errors.Is(err, ErrLocked) {
		return true, nil
	}
	if err != nil {
		return false, err
	}
	return false, l.Unlock()
}
