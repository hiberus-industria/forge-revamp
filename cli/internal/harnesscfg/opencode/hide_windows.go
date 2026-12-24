//go:build windows

package opencode

import (
	"os/exec"
	"syscall"

	"golang.org/x/sys/windows"
)

// hide lanza el binario sin consola: el daemon no tiene ninguna y Windows le abriría una
// ventana cada vez.
func hide(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
}
