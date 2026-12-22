package collect

import (
	"fmt"
	"os"
	"syscall"
)

// fileID es dispositivo:inodo:fecha de creación (ver fileid_linux.go).
func fileID(_ *os.File, info os.FileInfo) (string, error) {
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return "", fmt.Errorf("file identity: unsupported stat type %T", info.Sys())
	}
	return fmt.Sprintf("%d:%d:%d.%09d", st.Dev, st.Ino, st.Birthtimespec.Sec, st.Birthtimespec.Nsec), nil
}
