//go:build !windows

package collect

import (
	"fmt"
	"os"
	"syscall"
)

// fileID es dispositivo:inodo.
func fileID(_ *os.File, info os.FileInfo) (string, error) {
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return "", fmt.Errorf("file identity: unsupported stat type %T", info.Sys())
	}
	return fmt.Sprintf("%d:%d", st.Dev, st.Ino), nil
}
