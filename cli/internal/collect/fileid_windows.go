//go:build windows

package collect

import (
	"fmt"
	"os"

	"golang.org/x/sys/windows"
)

// fileID es volumen:índice del fichero (lo que usa os.SameFile).
func fileID(f *os.File, _ os.FileInfo) (string, error) {
	var d windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(windows.Handle(f.Fd()), &d); err != nil {
		return "", fmt.Errorf("file identity: %w", err)
	}
	return fmt.Sprintf("%d:%d:%d", d.VolumeSerialNumber, d.FileIndexHigh, d.FileIndexLow), nil
}
