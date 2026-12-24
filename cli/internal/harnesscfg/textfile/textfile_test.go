package textfile

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func write(t *testing.T, p, s string, perm os.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(s), perm); err != nil {
		t.Fatal(err)
	}
}

// content es lo que hay en p; "<none>" si no existe.
func content(t *testing.T, p string) string {
	t.Helper()
	b, err := os.ReadFile(p)
	if errors.Is(err, os.ErrNotExist) {
		return "<none>"
	}
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// addLine y dropLine ponen y quitan una línea de Forge.
const ours = "ours\n"

func addLine(data, _ []byte) (next, clean []byte, err error) {
	if bytes.Contains(data, []byte(ours)) {
		return data, nil, nil
	}
	return append(bytes.Clone(data), "\n"+ours...), data, nil
}

func dropLine(data, _ []byte) ([]byte, error) {
	return bytes.Replace(data, []byte("\n"+ours), nil, 1), nil
}

func edit(t *testing.T, p string) bool {
	t.Helper()
	changed, err := Edit(p, 0o600, Shell, addLine)
	if err != nil {
		t.Fatal(err)
	}
	return changed
}

func undo(t *testing.T, p string) bool {
	t.Helper()
	changed, err := Undo(p, Shell, dropLine)
	if err != nil {
		t.Fatal(err)
	}
	return changed
}

func TestBackupIsTheLastFileWithoutForge(t *testing.T) {
	p := filepath.Join(t.TempDir(), "f")
	write(t, p, "one", 0o600)
	if !edit(t, p) || edit(t, p) {
		t.Fatal("want one write")
	}
	if got := content(t, p+BackupSuffix); got != "one" {
		t.Fatalf("backup = %q", got)
	}
	if !undo(t, p) || undo(t, p) || content(t, p) != "one" {
		t.Fatalf("undo = %q", content(t, p))
	}
	// Desinstalado, la persona lo cambia y se vuelve a instalar.
	write(t, p, "two\n\n", 0o600)
	edit(t, p)
	undo(t, p)
	if got := content(t, p); got != "two\n\n" {
		t.Fatalf("after reinstalling = %q", got)
	}
}

// Una copia de otra instalación no hace pasar por ajeno un fichero que creó Forge.
func TestFileCreatedByForgeIsDeletedDespiteAnOldBackup(t *testing.T) {
	p := filepath.Join(t.TempDir(), "dir", "f")
	write(t, p, "old", 0o600)
	edit(t, p)
	undo(t, p)
	if err := os.Remove(p); err != nil {
		t.Fatal(err)
	}
	edit(t, p)
	if runtime.GOOS != "windows" {
		if info, _ := os.Stat(p); info.Mode().Perm() != 0o600 {
			t.Errorf("perm = %v", info.Mode().Perm())
		}
	}
	undo(t, p)
	if got := content(t, p); got != "<none>" {
		t.Fatalf("left %q", got)
	}
}

func TestUndoKeepsWhatThePersonAddedLater(t *testing.T) {
	p := filepath.Join(t.TempDir(), "f")
	write(t, p, "a", 0o600)
	edit(t, p)
	write(t, p, content(t, p)+"mine\n", 0o600)
	undo(t, p)
	if got := content(t, p); got != "amine\n" {
		t.Fatalf("undo = %q", got)
	}
}

func TestLinksAndPermissionsAreKept(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlinks and POSIX permissions")
	}
	for name, before := range map[string]string{"to a file": "a", "to nothing": "<none>"} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			link, target := filepath.Join(dir, "f"), filepath.Join(dir, "dotfiles", "f")
			if before != "<none>" {
				write(t, target, before, 0o640)
			} else if err := os.Mkdir(filepath.Dir(target), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(filepath.Join("dotfiles", "f"), link); err != nil {
				t.Fatal(err)
			}
			edit(t, link)
			if info, err := os.Lstat(link); err != nil || info.Mode()&os.ModeSymlink == 0 {
				t.Fatal("link replaced")
			}
			if info, _ := os.Stat(target); before != "<none>" && info.Mode().Perm() != 0o640 {
				t.Errorf("perm = %v", info.Mode().Perm())
			}
			undo(t, link)
			if got := content(t, target); got != before {
				t.Fatalf("target = %q, want %q", got, before)
			}
		})
	}
}

// La herramienta escribe su configuración mientras Forge la cambia: no se pierde nada.
func TestEditStartsAgainIfTheFileChanges(t *testing.T) {
	p := filepath.Join(t.TempDir(), "f")
	write(t, p, "a", 0o600)
	calls := 0
	_, err := Edit(p, 0o600, Shell, func(data, original []byte) ([]byte, []byte, error) {
		if calls++; calls == 1 {
			write(t, p, "tool", 0o600)
		}
		return addLine(data, original)
	})
	if err != nil || content(t, p) != "tool\n"+ours || content(t, p+BackupSuffix) != "tool" {
		t.Fatalf("%v: %q", err, content(t, p))
	}
	n := 0
	_, err = Edit(p, 0o600, Shell, func(data, _ []byte) ([]byte, []byte, error) {
		n++
		write(t, p, strings.Repeat("x", n), 0o600)
		return []byte("forge"), data, nil
	})
	if !errors.Is(err, ErrBusy) || content(t, p) != "xxx" {
		t.Fatalf("%v: %q", err, content(t, p))
	}
}

// Lo mismo si escribe cuando Forge ya tiene lo suyo en disco y va a sustituir el fichero.
func TestNothingIsLostRightBeforeReplacing(t *testing.T) {
	for name, op := range map[string]func(p string) error{
		"edit": func(p string) error { _, err := Edit(p, 0o600, Shell, addLine); return err },
		"undo": func(p string) error { _, err := Undo(p, Shell, dropLine); return err },
		"undo, deleting it": func(p string) error {
			_, err := Undo(p, Shell, func(data, _ []byte) ([]byte, error) {
				return bytes.TrimSuffix(data, []byte("x\n"+ours)), nil
			})
			return err
		},
		"settle": func(p string) error { return Settle(p, Shell) },
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			p := filepath.Join(dir, "f")
			switch name {
			case "settle":
				write(t, p, "\n", 0o600)
			case "undo, deleting it":
				write(t, p, "x\n"+ours, 0o600)
			default:
				write(t, p, "x\n"+ours, 0o600)
				if name == "edit" {
					write(t, p, "x", 0o600)
				}
			}
			calls := 0
			beforeReplace = func() {
				if calls++; calls == 1 {
					write(t, p, "tool\n", 0o600)
				}
			}
			defer func() { beforeReplace = func() {} }()
			if err := op(p); err != nil || calls == 0 {
				t.Fatalf("%v, %d calls", err, calls)
			}
			if got := content(t, p); !strings.HasPrefix(got, "tool\n") {
				t.Fatalf("lost what the tool wrote: %q", got)
			}
			if left, _ := filepath.Glob(filepath.Join(dir, ".*forge-tmp*")); len(left) > 0 {
				t.Fatalf("left %v", left)
			}
		})
	}
}

// La copia es lo que hay sin Forge: con lo que la persona ha cambiado desde la última.
func TestBackupFollowsThePerson(t *testing.T) {
	p := filepath.Join(t.TempDir(), "f")
	put := func(next, clean string) {
		t.Helper()
		if _, err := Edit(p, 0o600, Shell, func(_, _ []byte) ([]byte, []byte, error) { return []byte(next), []byte(clean), nil }); err != nil {
			t.Fatal(err)
		}
	}
	write(t, p, "a", 0o644)
	put("a\n"+ours, "a")
	put("a\n"+ours+"2", "a\n")
	if got := content(t, p+BackupSuffix); got != "a" {
		t.Errorf("same content, but the bytes of the person are gone: %q", got)
	}
	put("a\n"+ours+"3", "a\nb\n")
	if got := content(t, p+BackupSuffix); got != "a\nb\n" {
		t.Errorf("stale backup: %q", got)
	}
	if runtime.GOOS != "windows" {
		if info, _ := os.Stat(p + BackupSuffix); info.Mode().Perm() != 0o600 {
			t.Errorf("backup perm = %v: it can hold keys", info.Mode().Perm())
		}
		if _, err := Undo(p, Shell, func(_, _ []byte) ([]byte, error) { return []byte("a\nb"), nil }); err != nil {
			t.Fatal(err)
		}
		if info, _ := os.Stat(p); info.Mode().Perm() != 0o644 {
			t.Errorf("perm = %v", info.Mode().Perm())
		}
	}
	// Uno que creó Forge sigue sin copia, hasta que la persona pone algo.
	if err := errors.Join(os.Remove(p), os.Remove(p+BackupSuffix)); err != nil {
		t.Fatal(err)
	}
	put(ours, "")
	put(ours+"2", "\n")
	if got := content(t, p+BackupSuffix); got != "<none>" {
		t.Errorf("backup of a file created by Forge: %q", got)
	}
	put(ours+"3", "mine")
	if got := content(t, p+BackupSuffix); got != "mine" {
		t.Errorf("backup = %q", got)
	}
}

// El arranque de Forge y la variable de Copilot CLI van en el mismo fichero, cada uno con
// su dueño: salen en cualquier orden sin tocarse.
func TestTwoBlocksInTheSameFile(t *testing.T) {
	block := func(m Markers) string { return m.Start + "\nexport X=1\n" + m.End + "\n" }
	add := func(p string, m Markers) {
		if _, err := Edit(p, 0o644, Shell, func(data, _ []byte) ([]byte, []byte, error) {
			next, err := m.WithBlock(data, block(m))
			return next, WithoutBlocks(data), err
		}); err != nil {
			t.Fatal(err)
		}
	}
	drop := func(p string, m Markers) {
		if _, err := Undo(p, Shell, func(data, _ []byte) ([]byte, error) { return m.WithoutBlock(data) }); err != nil {
			t.Fatal(err)
		}
	}
	for _, before := range []string{"a=1", "a=1\n", "", "<none>"} {
		for _, order := range [][2]Markers{{ShellMarkers, CopilotMarkers}, {CopilotMarkers, ShellMarkers}} {
			p := filepath.Join(t.TempDir(), ".profile")
			if before != "<none>" {
				write(t, p, before, 0o644)
			}
			add(p, ShellMarkers)
			add(p, CopilotMarkers)
			drop(p, order[0])
			if got := content(t, p); !strings.HasSuffix(got, block(order[1])) || strings.Contains(got, order[0].Start+"\n") {
				t.Fatalf("after one: %q", got)
			}
			drop(p, order[1])
			if got := content(t, p); got != before {
				t.Errorf("%q, first %q: left %q", before, order[0].Start, got)
			}
		}
	}
}

func TestShellFiles(t *testing.T) {
	home := t.TempDir()
	config := filepath.Join(home, ".config")
	names := func() string {
		var out []string
		for _, f := range ShellFiles(home, config) {
			rel, _ := filepath.Rel(home, f.Path)
			out = append(out, filepath.ToSlash(rel))
		}
		return strings.Join(out, " ")
	}
	if got := names(); got != ".profile" {
		t.Fatalf("empty home: %s", got)
	}
	for _, n := range []string{".zshrc", ".bash_profile", ".config/fish/conf.d/mine.fish"} {
		write(t, filepath.Join(home, n), "", 0o644)
	}
	if got := names(); got != ".profile .bash_profile .zshrc .config/fish/conf.d/forge.fish" {
		t.Fatalf("got %s", got)
	}
}
