package collect

import (
	"fmt"
	"os"
)

// FileIdentity es la identidad de un fichero (dispositivo, inodo y fecha de
// creación, o volumen e índice en Windows): distingue un fichero recreado con el mismo nombre, como
// una base de datos que el harness borra y vuelve a crear.
func FileIdentity(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", fmt.Errorf("open source file: %w", err)
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	if err != nil {
		return "", fmt.Errorf("stat source file: %w", err)
	}
	return fileID(f, info)
}
