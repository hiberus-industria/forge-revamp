//go:build windows

package service

import (
	"errors"
	"fmt"

	"golang.org/x/sys/windows/registry"
)

// Clave Run del usuario: arranca el supervisor al iniciar sesión.
const (
	runKeyPath  = `Software\Microsoft\Windows\CurrentVersion\Run`
	runKeyValue = "Forge"
)

func setRunKey(value string) error {
	k, _, err := registry.CreateKey(registry.CURRENT_USER, runKeyPath, registry.SET_VALUE)
	if err != nil {
		return fmt.Errorf("open HKCU\\%s: %w", runKeyPath, err)
	}
	defer func() { _ = k.Close() }()
	if err := k.SetStringValue(runKeyValue, value); err != nil {
		return fmt.Errorf("set HKCU\\%s\\%s: %w", runKeyPath, runKeyValue, err)
	}
	return nil
}

func getRunKey() (string, bool, error) {
	k, err := registry.OpenKey(registry.CURRENT_USER, runKeyPath, registry.QUERY_VALUE)
	if errors.Is(err, registry.ErrNotExist) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("open HKCU\\%s: %w", runKeyPath, err)
	}
	defer func() { _ = k.Close() }()
	v, _, err := k.GetStringValue(runKeyValue)
	if errors.Is(err, registry.ErrNotExist) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("read HKCU\\%s\\%s: %w", runKeyPath, runKeyValue, err)
	}
	return v, true, nil
}

func deleteRunKey() error {
	k, err := registry.OpenKey(registry.CURRENT_USER, runKeyPath, registry.SET_VALUE)
	if errors.Is(err, registry.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("open HKCU\\%s: %w", runKeyPath, err)
	}
	defer func() { _ = k.Close() }()
	if err := k.DeleteValue(runKeyValue); err != nil && !errors.Is(err, registry.ErrNotExist) {
		return fmt.Errorf("delete HKCU\\%s\\%s: %w", runKeyPath, runKeyValue, err)
	}
	return nil
}
