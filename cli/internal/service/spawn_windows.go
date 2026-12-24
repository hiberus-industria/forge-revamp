//go:build windows

package service

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"

	"golang.org/x/sys/windows"
)

// Spawn arranca exe desacoplado y sin ventana: grupo de procesos propio (un
// Ctrl+C en el terminal no le llega) y fuera del job del terminal si este lo
// permite (si no, al cerrar el terminal moriría con él; el guardián y la
// clave Run son la primera red).
func Spawn(exe string, args ...string) error {
	base := uint32(windows.CREATE_NO_WINDOW | windows.CREATE_NEW_PROCESS_GROUP)
	err := start(exe, args, base|windows.CREATE_BREAKAWAY_FROM_JOB)
	if err != nil {
		err = start(exe, args, base)
	}
	return err
}

func start(exe string, args []string, flags uint32) error {
	cmd := exec.Command(exe, args...)
	cmd.Env = daemonEnv(os.Environ())
	cmd.Dir = filepath.Dir(exe) // no la de quien lo lanza: en Windows no se podría borrar
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: flags}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start %s: %w", exe, err)
	}
	if err := cmd.Process.Release(); err != nil {
		return fmt.Errorf("release %s: %w", exe, err)
	}
	return nil
}
