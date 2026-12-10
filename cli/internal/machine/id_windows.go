package machine

import (
	"fmt"

	"golang.org/x/sys/windows/registry"
)

// osID lee MachineGuid del registro (vista de 64 bits).
func osID() (string, error) {
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, `SOFTWARE\Microsoft\Cryptography`, registry.QUERY_VALUE|registry.WOW64_64KEY)
	if err != nil {
		return "", fmt.Errorf("%w: open registry: %w", ErrNoMachineID, err)
	}
	defer func() { _ = k.Close() }()
	v, _, err := k.GetStringValue("MachineGuid")
	if err != nil {
		return "", fmt.Errorf("%w: MachineGuid: %w", ErrNoMachineID, err)
	}
	return v, nil
}
