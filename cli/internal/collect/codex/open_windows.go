package codex

import (
	"fmt"
	"os"

	"golang.org/x/sys/windows"
)

// Codex puede escribir, archivar o sustituir el rollout mientras se lee.
// os.Open en Windows no garantiza FILE_SHARE_DELETE.
func openShared(path string) (*os.File, error) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, fmt.Errorf("encode rollout path: %w", err)
	}
	const share = windows.FILE_SHARE_READ | windows.FILE_SHARE_WRITE | windows.FILE_SHARE_DELETE
	h, err := windows.CreateFile(name, windows.GENERIC_READ, share, nil, windows.OPEN_EXISTING, windows.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		return nil, fmt.Errorf("open shared rollout: %w", err)
	}
	return os.NewFile(uintptr(h), path), nil
}
