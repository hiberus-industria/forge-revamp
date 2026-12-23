package main

import (
	"os"
	"os/exec"
	"strconv"
	"syscall"
)

func child(out string, f *os.File) *exec.Cmd {
	h := syscall.Handle(f.Fd())
	_ = syscall.SetHandleInformation(h, syscall.HANDLE_FLAG_INHERIT, syscall.HANDLE_FLAG_INHERIT)
	c := exec.Command(os.Args[0], "inherit", out, strconv.FormatUint(uint64(h), 10))
	c.SysProcAttr = &syscall.SysProcAttr{AdditionalInheritedHandles: []syscall.Handle{h}}
	return c
}
