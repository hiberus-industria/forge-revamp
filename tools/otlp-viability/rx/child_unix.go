//go:build !windows

package main

import (
	"os"
	"os/exec"
)

func child(out string, f *os.File) (*exec.Cmd, error) {
	c := exec.Command(os.Args[0], "inherit", out, "3")
	c.ExtraFiles = []*os.File{f}
	return c, nil
}
