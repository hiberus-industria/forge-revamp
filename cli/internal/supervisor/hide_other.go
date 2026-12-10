//go:build !windows

package supervisor

import "os/exec"

func hide(*exec.Cmd) {}
