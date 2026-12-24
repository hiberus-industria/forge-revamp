//go:build !windows

package translate

import (
	"os"
	"testing"
)

// lockFile deja el fichero sin permisos: no se puede leer ni vaciar.
func lockFile(t *testing.T, path string) (unlock func()) {
	t.Helper()
	if os.Getuid() == 0 {
		t.Skip("root can always read it")
	}
	must(t, os.Chmod(path, 0))
	return func() { must(t, os.Chmod(path, 0o600)) }
}
