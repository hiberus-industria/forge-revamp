package receiver

import (
	"fmt"
	"os"

	"golang.org/x/sys/unix"
)

// redirectStderr lleva la salida y los errores a path. launchd los deja apuntando
// al puerto: un pánico escrito ahí se perdería.
func redirectStderr(path string) error {
	flags := os.O_WRONLY | os.O_CREATE | os.O_APPEND
	// Un receptor que no arranca escribe aquí una vez por segundo: que no crezca sin fin.
	if st, err := os.Stat(path); err == nil && st.Size() > 1<<20 {
		flags |= os.O_TRUNC
	}
	f, err := os.OpenFile(path, flags, 0o600)
	if err != nil {
		return fmt.Errorf("open %s: %w", path, err)
	}
	defer func() { _ = f.Close() }()
	for _, fd := range []int{1, 2} {
		if err := unix.Dup2(int(f.Fd()), fd); err != nil {
			return fmt.Errorf("redirect descriptor %d: %w", fd, err)
		}
	}
	return nil
}
