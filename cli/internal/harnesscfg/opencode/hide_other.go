//go:build !windows

package opencode

import "os/exec"

func hide(*exec.Cmd) {}
