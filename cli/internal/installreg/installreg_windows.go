//go:build windows

package installreg

import (
	"errors"
	"fmt"

	"golang.org/x/sys/windows/registry"
)

func remove(k keys, dir string) (Report, error) {
	var r Report
	var errs []error
	ok, err := removeFromPath(k.env, dir)
	r.PathEntry = ok
	errs = append(errs, err)
	ok, err = removeApp(k.uninstall, dir)
	r.App = ok
	errs = append(errs, err)
	return r, errors.Join(errs...)
}

// removeFromPath reescribe el PATH del usuario sin dir, con el mismo tipo de
// valor (REG_EXPAND_SZ suele llevar %VARIABLES% que no se deben expandir).
func removeFromPath(envKey, dir string) (bool, error) {
	k, err := registry.OpenKey(registry.CURRENT_USER, envKey, registry.QUERY_VALUE|registry.SET_VALUE)
	if errors.Is(err, registry.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("open HKCU\\%s: %w", envKey, err)
	}
	defer func() { _ = k.Close() }()
	// GetStringValue no expande: devuelve el valor tal cual y su tipo.
	path, kind, err := k.GetStringValue("Path")
	if errors.Is(err, registry.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("read HKCU\\%s\\Path: %w", envKey, err)
	}
	next, found := removePathEntry(path, dir)
	if !found {
		return false, nil
	}
	if kind == registry.EXPAND_SZ {
		err = k.SetExpandStringValue("Path", next)
	} else {
		err = k.SetStringValue("Path", next)
	}
	if err != nil {
		return false, fmt.Errorf("write HKCU\\%s\\Path: %w", envKey, err)
	}
	return true, nil
}

// removeApp borra la entrada de «Aplicaciones instaladas» si su
// InstallLocation es dir.
func removeApp(appKey, dir string) (bool, error) {
	mine, err := isOurs(appKey, dir)
	if err != nil || !mine {
		return false, err
	}
	if err := registry.DeleteKey(registry.CURRENT_USER, appKey); err != nil && !errors.Is(err, registry.ErrNotExist) {
		return false, fmt.Errorf("delete HKCU\\%s: %w", appKey, err)
	}
	return true, nil
}

func isOurs(appKey, dir string) (bool, error) {
	k, err := registry.OpenKey(registry.CURRENT_USER, appKey, registry.QUERY_VALUE)
	if errors.Is(err, registry.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("open HKCU\\%s: %w", appKey, err)
	}
	defer func() { _ = k.Close() }()
	loc, _, err := k.GetStringValue("InstallLocation")
	if errors.Is(err, registry.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("read HKCU\\%s\\InstallLocation: %w", appKey, err)
	}
	return sameDir(loc, dir), nil
}

func setVersion(k keys, dir, version string) error {
	mine, err := isOurs(k.uninstall, dir)
	if err != nil || !mine {
		return err
	}
	key, err := registry.OpenKey(registry.CURRENT_USER, k.uninstall, registry.SET_VALUE)
	if err != nil {
		return fmt.Errorf("open HKCU\\%s: %w", k.uninstall, err)
	}
	defer func() { _ = key.Close() }()
	if err := key.SetStringValue("DisplayVersion", version); err != nil {
		return fmt.Errorf("set HKCU\\%s\\DisplayVersion: %w", k.uninstall, err)
	}
	return nil
}

// sameDir compara dos carpetas como Windows.
func sameDir(a, b string) bool { return normalizeDir(a) == normalizeDir(b) }
