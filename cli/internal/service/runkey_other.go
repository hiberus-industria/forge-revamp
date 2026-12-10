//go:build !windows

package service

import "fmt"

func setRunKey(string) error { return fmt.Errorf("%w: Run key", ErrUnsupported) }

func getRunKey() (string, bool, error) { return "", false, nil }

func deleteRunKey() error { return nil }
