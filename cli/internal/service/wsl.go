package service

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"path/filepath"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// profileBlock arranca el daemon al abrir un terminal de la distro (WSL bajo
// demanda). Con la ruta absoluta: el PATH aún puede no tener ~/.local/bin.
func profileBlock(e Env) string {
	exe := textfile.ShellQuote(e.Exe)
	return textfile.ShellMarkers.Start + "\n" +
		"# Lo gestiona Forge: arranca su daemon si no corre (WSL; se para solo tras 30 min sin uso).\n" +
		"[ -x " + exe + " ] && (" + exe + " daemon --ensure >/dev/null 2>&1 &)\n" +
		textfile.ShellMarkers.End + "\n"
}

// profiles son los ficheros de arranque del shell donde va el bloque: los
// que existan (bash interactivo lee .bashrc; los de login, .profile; zsh,
// .zshrc). Si no hay ninguno, se crea .profile. --ensure es idempotente y
// barato: que corra dos veces no importa.
func (e Env) profiles() []string {
	var out []string
	for _, n := range []string{".profile", ".bashrc", ".zshrc"} {
		p := filepath.Join(e.UserHome, n)
		if fileExists(p) {
			out = append(out, p)
		}
	}
	if len(out) == 0 {
		out = []string{filepath.Join(e.UserHome, ".profile")}
	}
	return out
}

func installProfiles(e Env) error {
	block := profileBlock(e)
	for _, p := range e.profiles() {
		f, err := textfile.Load(p, 0o644)
		if err != nil {
			return err
		}
		next, err := textfile.ShellMarkers.WithBlock(f.Data, block)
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
	for _, n := range []string{".profile", ".bashrc", ".zshrc"} {
		f, err := textfile.Load(filepath.Join(e.UserHome, n), 0o644)
		if err != nil || !f.Exists {
			errs = append(errs, err)
			continue
		}
		next, err := textfile.ShellMarkers.WithoutBlock(f.Data)
		if err != nil {
			errs = append(errs, fmt.Errorf("%s: %w", f.Path, err))
			continue
		}
		if !bytes.Equal(next, f.Data) {
			errs = append(errs, textfile.WriteAtomic(f.Path, next, f.Perm))
		}
	}
	return errors.Join(errs...)
}

func checkWSL(ctx context.Context, e Env) (Status, error) {
	st := Status{Mechanism: "WSL bajo demanda"}
	block := profileBlock(e)
	var missing []string
	for _, p := range e.profiles() {
		f, err := textfile.Load(p, 0o644)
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
		case string(f.Data[start:end]) != block:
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
