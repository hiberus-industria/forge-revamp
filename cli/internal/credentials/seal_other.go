//go:build !windows

package credentials

// En macOS y Linux la protección es el permiso 0600 del fichero y 0700 de
// state/ (D64): solo la persona lo lee.
func seal(plain []byte) ([]byte, error)    { return plain, nil }
func unseal(sealed []byte) ([]byte, error) { return sealed, nil }
func isWindows() bool                      { return false }
