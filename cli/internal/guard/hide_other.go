//go:build !windows

package guard

import "os/exec"

func hide(*exec.Cmd) {}
