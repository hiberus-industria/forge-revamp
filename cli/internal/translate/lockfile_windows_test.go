package translate

import (
	"syscall"
	"testing"
)

// lockFile deja el fichero en manos de otro, como hace un antivirus al mirarlo.
func lockFile(t *testing.T, path string) (unlock func()) {
	t.Helper()
	name, err := syscall.UTF16PtrFromString(path)
	must(t, err)
	h, err := syscall.CreateFile(name, syscall.GENERIC_READ, 0, nil, syscall.OPEN_EXISTING, 0, 0)
	must(t, err)
	return func() { must(t, syscall.CloseHandle(h)) }
}
