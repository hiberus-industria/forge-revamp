package cli

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/config"
	"github.com/hiberus-industria/forge/cli/internal/device"
	"github.com/hiberus-industria/forge/cli/internal/home"
)

// El daemon borra al arrancar los binarios que apartó forge update, también los que dejó
// sin versión el CLI publicado: el que estaba en uso al actualizar ya no lo está.
func TestDaemonRemovesTheOldBinaries(t *testing.T) {
	dir := t.TempDir()
	for name, value := range map[string]string{"HOME": dir, "USERPROFILE": dir, home.DevEnv: filepath.Join(dir, "forge"), config.ServerURLEnv: "http://127.0.0.1:1"} {
		t.Setenv(name, value)
	}
	exe := filepath.Join(dir, "forge.exe")
	old := []string{exe + ".old", exe + ".0.1.0.old", filepath.Join(dir, "forge-daemon.exe.0.1.0.old")}
	for _, p := range append(old, exe) {
		must(t, os.WriteFile(p, nil, 0o755))
	}
	if err := runDaemon(context.Background(), "0.2.0", nil, daemonOpts{once: true, exe: exe}); !errors.Is(err, device.ErrNotRegistered) {
		t.Fatal(err) // sin sesión, la pasada acaba ahí
	}
	for _, p := range old {
		if _, err := os.Stat(p); !errors.Is(err, fs.ErrNotExist) {
			t.Errorf("%s is still there (%v)", filepath.Base(p), err)
		}
	}
	if _, err := os.Stat(exe); err != nil {
		t.Error(err)
	}
}
