package service

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// profileBlock arranca Forge al abrir un terminal de la distro. Con la ruta absoluta:
// el PATH aún puede no tener ~/.local/bin. Sin SIGHUP: un terminal que se cierra al
// instante (wsl -- bash -lc …) lo mataría antes de arrancar nada.
func profileBlock(e Env) string {
	exe := textfile.ShellQuote(e.Exe)
	return textfile.ShellMarkers.Start + "\n" +
		"# Lo gestiona Forge: lo arranca si no está en marcha.\n" +
		"[ -x " + exe + " ] && (trap '' HUP; " + exe + " daemon --ensure >/dev/null 2>&1 &)\n" +
		textfile.ShellMarkers.End + "\n"
}

// fishBlock es el mismo bloque para fish, que no lee los demás ficheros.
func fishBlock(e Env) string {
	exe := textfile.ShellQuote(e.Exe)
	return textfile.ShellMarkers.Start + "\n" +
		"# Lo gestiona Forge: lo arranca si no está en marcha.\n" +
		"if test -x " + exe + "\n" +
		`    sh -c 'trap "" HUP; "$0" daemon --ensure >/dev/null 2>&1 &' ` + exe + "\n" +
		"end\n" +
		textfile.ShellMarkers.End + "\n"
}

// profile es un fichero de arranque del shell y el bloque que lleva.
type profile struct{ path, block string }

// allProfiles son todos los que puede tocar Forge. El primero se crea si falta.
func (e Env) allProfiles() []profile {
	block := profileBlock(e)
	var out []profile
	for _, n := range []string{".profile", ".bash_profile", ".bashrc", ".zshrc"} {
		out = append(out, profile{filepath.Join(e.UserHome, n), block})
	}
	return append(out, profile{filepath.Join(e.userConfig(), "fish", "conf.d", "forge.fish"), fishBlock(e)})
}

// profiles son los que tocan aquí: .profile, los demás que existan y, si se usa fish,
// uno propio en su conf.d. --ensure es idempotente y barato: que corra dos veces no
// importa.
func (e Env) profiles() []profile {
	return slices.DeleteFunc(e.allProfiles(), func(p profile) bool {
		switch filepath.Ext(p.path) {
		case ".profile":
			return false
		case ".fish":
			return !fileExists(filepath.Dir(p.path))
		}
		return !fileExists(p.path)
	})
}

func installProfiles(e Env) error {
	for _, p := range e.profiles() {
		f, err := textfile.Load(p.path, 0o644)
		if err != nil {
			return err
		}
		next, err := textfile.ShellMarkers.WithBlock(f.Data, p.block)
		if err != nil {
			return fmt.Errorf("%s: %w", f.Path, err)
		}
		if f.Exists && bytes.Equal(next, f.Data) {
			continue
		}
		if err := f.Save(next); err != nil {
			return err
		}
	}
	return nil
}

func uninstallProfiles(e Env) error {
	var errs []error
	for _, p := range e.allProfiles() {
		f, err := textfile.Load(p.path, 0o644)
		if err != nil || !f.Exists {
			errs = append(errs, err)
			continue
		}
		next, err := textfile.ShellMarkers.WithoutBlock(f.Data)
		if err != nil {
			errs = append(errs, fmt.Errorf("%s: %w", f.Path, err))
			continue
		}
		switch {
		case bytes.Equal(next, f.Data):
		case len(next) == 0 && filepath.Ext(p.path) == ".fish": // es solo de Forge
			errs = append(errs, os.Remove(p.path))
		default:
			errs = append(errs, textfile.WriteAtomic(f.Path, next, f.Perm))
		}
	}
	return errors.Join(errs...)
}

func checkWSL(ctx context.Context, e Env) (Status, error) {
	st := Status{Mechanism: "WSL bajo demanda"}
	var missing []string
	for _, p := range e.profiles() {
		f, err := textfile.Load(p.path, 0o644)
		if err != nil {
			return st, err
		}
		start, end, err := textfile.ShellMarkers.Find(f.Data)
		switch {
		case err != nil:
			st.Installed = true
			st.Problems = append(st.Problems, fmt.Sprintf("%s: %v", f.Path, err))
		case start < 0:
			missing = append(missing, "falta el arranque de Forge en "+f.Path)
		case string(f.Data[start:end]) != p.block:
			st.Installed = true
			st.Problems = append(st.Problems, "el arranque de Forge en "+f.Path+" no apunta a este binario o se ha editado")
		default:
			st.Installed = true
		}
	}
	// Sin bloque en ningún fichero es «sin instalar», no un fallo de cada uno.
	if st.Installed {
		st.Problems = append(st.Problems, missing...)
	}
	if fileExists(e.unitPath()) {
		sd, err := checkSystemd(e)
		if err != nil {
			return st, err
		}
		st.Mechanism += " + systemd --user"
		st.Problems = append(st.Problems, sd.Problems...)
	} else if e.systemdUser(ctx) && st.Installed {
		st.Problems = append(st.Problems, "la distro tiene systemd y falta el servicio de usuario")
	}
	return st, nil
}
