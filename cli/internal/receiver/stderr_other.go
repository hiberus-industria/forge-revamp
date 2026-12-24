//go:build !darwin

package receiver

// redirectStderr solo hace falta con launchd: systemd lleva la salida a su log.
func redirectStderr(string) error { return nil }
