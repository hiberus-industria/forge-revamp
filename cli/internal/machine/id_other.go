//go:build !linux && !darwin && !windows

package machine

func osID() (string, error) { return "", ErrNoMachineID }
