package collect

import (
	"fmt"
	"os"

	"golang.org/x/sys/unix"
)

// fileID es dispositivo:inodo:fecha de creación. El inodo solo no basta: ext4
// da a un fichero nuevo el que acaba de liberar otro borrado. Si el sistema de
// ficheros no guarda la fecha de creación, queda a cero.
func fileID(f *os.File, _ os.FileInfo) (string, error) {
	var st unix.Statx_t
	if err := unix.Statx(int(f.Fd()), "", unix.AT_EMPTY_PATH, unix.STATX_INO|unix.STATX_BTIME, &st); err != nil {
		return "", fmt.Errorf("file identity: %w", err)
	}
	var birth unix.StatxTimestamp
	if st.Mask&unix.STATX_BTIME != 0 {
		birth = st.Btime
	}
	return fmt.Sprintf("%d:%d:%d.%09d", unix.Mkdev(st.Dev_major, st.Dev_minor), st.Ino, birth.Sec, birth.Nsec), nil
}
