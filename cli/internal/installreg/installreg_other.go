//go:build !windows

package installreg

func remove(keys, string) (Report, error) { return Report{}, nil }

func setVersion(keys, string, string) error { return nil }
