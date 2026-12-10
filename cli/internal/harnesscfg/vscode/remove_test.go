package vscode

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"testing"
)

func remove(t *testing.T, p string) bool {
	t.Helper()
	changed, err := RemoveSettings(p, outfile)
	if err != nil {
		t.Fatal(err)
	}
	return changed
}

// Aplicar y quitar deja el fichero como estaba: las claves añadidas se van y
// la que Forge cambió vuelve a su valor anterior (de la copia de seguridad).
func TestRemoveSettingsUndoesApply(t *testing.T) {
	for name, original := range map[string]string{
		"trailing comma and comments": userSettings,
		"no trailing comma":           "{\n  \"editor.fontSize\": 14 // grande\n  // al final\n}\n",
		"crlf":                        "{\r\n    \"editor.fontSize\": 14\r\n}\r\n",
		"empty object":                "{}\n",
	} {
		t.Run(name, func(t *testing.T) {
			p := filepath.Join(t.TempDir(), "settings.json")
			write(t, p, original)
			apply(t, p)
			if !remove(t, p) {
				t.Fatal("nothing removed")
			}
			if got := read(t, p); got != original {
				t.Fatalf("not restored:\n%s\nwant:\n%s", got, original)
			}
			if read(t, p+BackupSuffix) != original {
				t.Fatal("backup changed")
			}
			if remove(t, p) {
				t.Fatal("second remove changed the file")
			}
		})
	}
}

// Lo que la persona cambió después de Forge, y lo que ya tenía igual antes,
// se queda.
func TestRemoveSettingsKeepsWhatThePersonOwns(t *testing.T) {
	p := filepath.Join(t.TempDir(), "settings.json")
	write(t, p, "{\n  \""+KeyEnabled+"\": true\n}\n")
	apply(t, p)
	// Después, la persona activa la captura de contenido.
	s := read(t, p)
	write(t, p, s[:len(s)-len("false\n}\n")]+"true\n}\n")

	remove(t, p)
	got := effective(t, read(t, p))
	if got[KeyEnabled] != "true" {
		t.Errorf("%s (already set before Forge) removed", KeyEnabled)
	}
	if got[KeyCaptureContent] != "true" {
		t.Errorf("%s changed by the person removed", KeyCaptureContent)
	}
	for _, k := range []string{KeyExporterType, KeyOutfile} {
		if _, ok := got[k]; ok {
			t.Errorf("%s left behind", k)
		}
	}
}

// Sin copia de seguridad (VS Code sin settings al instalar): se borran las
// claves de Forge.
func TestRemoveSettingsWithoutBackupDeletesForgeKeys(t *testing.T) {
	p := filepath.Join(t.TempDir(), "settings.json")
	apply(t, p)
	remove(t, p)
	if got := effective(t, read(t, p)); len(got) != 0 {
		t.Fatalf("left: %v", got)
	}
}

func TestRemoveSettingsMissingFileIsNoop(t *testing.T) {
	if remove(t, filepath.Join(t.TempDir(), "settings.json")) {
		t.Fatal("changed a missing file")
	}
}

func TestRemoveServerEnv(t *testing.T) {
	dir := t.TempDir()

	// Lo creó Forge (sin copia): se borra el fichero.
	p := filepath.Join(dir, "a", "server-env-setup")
	if _, err := ApplyServerEnv(p, outfile, testExe); err != nil {
		t.Fatal(err)
	}
	if changed, err := RemoveServerEnv(p); err != nil || !changed {
		t.Fatalf("remove: %v, %v", changed, err)
	}
	if _, err := os.Stat(p); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("file created by Forge left: %v", err)
	}

	// Con líneas de la persona: solo se va el bloque.
	q := filepath.Join(dir, "b", "server-env-setup")
	const own = "# de la persona\nexport FOO=1\n"
	write(t, q, own)
	if _, err := ApplyServerEnv(q, outfile, testExe); err != nil {
		t.Fatal(err)
	}
	if _, err := RemoveServerEnv(q); err != nil {
		t.Fatal(err)
	}
	if got := read(t, q); got != own {
		t.Fatalf("got %q", got)
	}
	if changed, err := RemoveServerEnv(q); err != nil || changed {
		t.Fatalf("second remove: %v, %v", changed, err)
	}
}
