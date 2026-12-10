package supervisor

import (
	"context"
	"fmt"
	"os/exec"
)

// DaemonStart lanza «exe daemon» sin ventana; al cancelar ctx lo mata.
func DaemonStart(exe string) Start {
	return func(ctx context.Context) (func() error, error) {
		cmd := exec.CommandContext(ctx, exe, "daemon")
		hide(cmd)
		if err := cmd.Start(); err != nil {
			return nil, fmt.Errorf("start %s daemon: %w", exe, err)
		}
		return cmd.Wait, nil
	}
}
