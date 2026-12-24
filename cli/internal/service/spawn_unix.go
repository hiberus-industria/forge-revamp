//go:build !windows

package service

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
)

// Spawn arranca exe desacoplado: sesión propia (no muere al cerrar el
// terminal) y sin entrada ni salida (el daemon escribe en ~/forge/logs).
func Spawn(exe string, args ...string) error {
	cmd := exec.Command(exe, args...)
	cmd.Env = daemonEnv(os.Environ())
	cmd.Dir = filepath.Dir(exe) // no la de quien lo lanza: en Windows no se podría borrar
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	devnull, err := os.OpenFile(os.DevNull, os.O_RDWR, 0)
	if err != nil {
		return fmt.Errorf("open %s: %w", os.DevNull, err)
	}
	defer func() { _ = devnull.Close() }()
	cmd.Stdin, cmd.Stdout, cmd.Stderr = devnull, devnull, devnull
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start %s: %w", exe, err)
	}
	if err := cmd.Process.Release(); err != nil {
		return fmt.Errorf("release %s: %w", exe, err)
	}
	return nil
}
