// Package userenv son las variables de entorno del usuario de Windows
// (HKCU\Environment).
package userenv

import (
	"errors"
	"fmt"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
)

// New son las de quien ejecuta Forge.
func New() harnesscfg.UserEnv { return store{`Environment`} }

// store es una clave de HKCU; los tests usan otra.
type store struct{ key string }

func (s store) Get(name string) (value string, ok bool, err error) {
	k, err := registry.OpenKey(registry.CURRENT_USER, s.key, registry.QUERY_VALUE)
	if errors.Is(err, registry.ErrNotExist) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("open HKCU\\%s: %w", s.key, err)
	}
	defer func() { _ = k.Close() }()
	value, _, err = k.GetStringValue(name)
	if errors.Is(err, registry.ErrNotExist) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("read HKCU\\%s\\%s: %w", s.key, name, err)
	}
	return value, true, nil
}

func (s store) Set(name, value string) error {
	return s.change(func(k registry.Key) error { return k.SetStringValue(name, value) }, name)
}

func (s store) Unset(name string) error {
	return s.change(func(k registry.Key) error { return k.DeleteValue(name) }, name)
}

func (s store) change(fn func(registry.Key) error, name string) error {
	k, _, err := registry.CreateKey(registry.CURRENT_USER, s.key, registry.SET_VALUE)
	if err != nil {
		return fmt.Errorf("open HKCU\\%s: %w", s.key, err)
	}
	defer func() { _ = k.Close() }()
	if err := fn(k); err != nil && !errors.Is(err, registry.ErrNotExist) {
		return fmt.Errorf("change HKCU\\%s\\%s: %w", s.key, name, err)
	}
	announce()
	return nil
}

var sendMessageTimeout = windows.NewLazySystemDLL("user32.dll").NewProc("SendMessageTimeoutW")

// announce avisa a las ventanas de que el entorno ha cambiado: sin el aviso, lo que se
// abra desde el escritorio no lo ve hasta la próxima sesión. Una ventana que no contesta no
// lo frena.
func announce() {
	const (
		broadcast       = 0xffff
		settingChange   = 0x001a
		abortIfHung     = 0x0002
		timeoutMillisec = 1000
	)
	section, _ := windows.UTF16PtrFromString("Environment") // sin nulos: no falla
	_, _, _ = sendMessageTimeout.Call(broadcast, settingChange, 0, uintptr(unsafe.Pointer(section)), abortIfHung, timeoutMillisec, 0)
}
