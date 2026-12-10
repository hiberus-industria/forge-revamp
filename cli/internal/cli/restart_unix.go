//go:build !windows

package cli

import (
	"fmt"
	"os"
	"syscall"
)

// restartDaemon sustituye este proceso por el binario nuevo con los mismos
// argumentos: mismo PID, así systemd y launchd no notan nada y en WSL bajo
// demanda el daemon sigue sin que nadie lo relance. El lock ya está suelto.
func restartDaemon(exe string) error {
	if err := syscall.Exec(exe, os.Args, os.Environ()); err != nil {
		return fmt.Errorf("re-exec %s: %w", exe, err)
	}
	return nil
}
