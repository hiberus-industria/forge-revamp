package main

import (
	"os"
	"os/exec"
	"strconv"
	"syscall"
	"unsafe"
)

var setInformationFile = syscall.NewLazyDLL("ntdll.dll").NewProc("NtSetInformationFile")

// detach suelta el puerto de la cola de E/S (IOCP) del receptor anterior. La atadura es del puerto y no del
// proceso ni del duplicado: sin soltarla, el receptor siguiente falla con «The parameter is incorrect».
func detach(h syscall.Handle) error {
	const (
		fileReplaceCompletionInformation = 61         // Windows 8.1 o posterior
		statusInvalidParameter           = 0xC000000D // no había nada que soltar: el primer receptor
	)
	var status, none [2]uintptr
	r, _, _ := setInformationFile.Call(uintptr(h), uintptr(unsafe.Pointer(&status)), uintptr(unsafe.Pointer(&none)),
		unsafe.Sizeof(none), fileReplaceCompletionInformation)
	if r != 0 && uint32(r) != statusInvalidParameter {
		return syscall.Errno(r)
	}
	return nil
}

func child(out string, f *os.File) (*exec.Cmd, error) {
	h := syscall.Handle(f.Fd())
	if err := detach(h); err != nil {
		return nil, err
	}
	if err := syscall.SetHandleInformation(h, syscall.HANDLE_FLAG_INHERIT, syscall.HANDLE_FLAG_INHERIT); err != nil {
		return nil, err
	}
	c := exec.Command(os.Args[0], "inherit", out, strconv.FormatUint(uint64(h), 10))
	c.SysProcAttr = &syscall.SysProcAttr{AdditionalInheritedHandles: []syscall.Handle{h}}
	return c, nil
}
