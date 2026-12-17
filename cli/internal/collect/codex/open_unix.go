//go:build !windows

package codex

import (
	"fmt"
	"os"
)

func openShared(path string) (*os.File, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, fmt.Errorf("open rollout: %w", err)
	}
	return f, nil
}
