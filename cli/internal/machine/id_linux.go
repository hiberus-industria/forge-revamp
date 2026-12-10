package machine

// osID lee el machine-id de systemd/dbus. Cada distro WSL tiene el suyo, como
// su ~/forge (D65).
func osID() (string, error) {
	return readFirst("/etc/machine-id", "/var/lib/dbus/machine-id")
}
