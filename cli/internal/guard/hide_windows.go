//go:build windows

package guard

import (
	"os/exec"
	"syscall"

	"golang.org/x/sys/windows"
)

// hide lanza el proceso sin consola: el guardián no tiene ninguna
// (-H=windowsgui) y Windows le abriría una ventana.
func hide(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
}
