//go:build windows

package installreg

import (
	"fmt"
	"testing"
	"time"

	"golang.org/x/sys/windows/registry"
)

// testKeys crea claves de prueba bajo HKCU\Software\ForgeTest-<n> (no toca
// el PATH real ni «Aplicaciones instaladas»).
func testKeys(t *testing.T) keys {
	t.Helper()
	root := fmt.Sprintf(`Software\ForgeTest-%d`, time.Now().UnixNano())
	k := keys{env: root + `\Environment`, uninstall: root + `\Uninstall\Forge`}
	t.Cleanup(func() {
		_ = registry.DeleteKey(registry.CURRENT_USER, k.uninstall)
		_ = registry.DeleteKey(registry.CURRENT_USER, root+`\Uninstall`)
		_ = registry.DeleteKey(registry.CURRENT_USER, k.env)
		_ = registry.DeleteKey(registry.CURRENT_USER, root)
	})
	return k
}

func create(t *testing.T, path string, set func(registry.Key) error) {
	t.Helper()
	k, _, err := registry.CreateKey(registry.CURRENT_USER, path, registry.ALL_ACCESS)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = k.Close() }()
	if err := set(k); err != nil {
		t.Fatal(err)
	}
}

func TestRemoveKeepsExpandStringAndOtherInstalls(t *testing.T) {
	k := testKeys(t)
	dir := `C:\Users\ana\AppData\Local\Programs\forge`
	create(t, k.env, func(key registry.Key) error {
		return key.SetExpandStringValue("Path", `%USERPROFILE%\bin;`+dir)
	})
	create(t, k.uninstall, func(key registry.Key) error {
		if err := key.SetStringValue("InstallLocation", dir+`\`); err != nil {
			return err
		}
		return key.SetStringValue("DisplayVersion", "0.1.0")
	})

	if err := setVersion(k, dir, "0.2.0"); err != nil {
		t.Fatal(err)
	}
	key, err := registry.OpenKey(registry.CURRENT_USER, k.uninstall, registry.QUERY_VALUE)
	if err != nil {
		t.Fatal(err)
	}
	v, _, _ := key.GetStringValue("DisplayVersion")
	_ = key.Close()
	if v != "0.2.0" {
		t.Fatalf("DisplayVersion = %q", v)
	}

	// Otra carpeta: no se toca la entrada.
	if r, err := remove(k, `D:\otra\forge`); err != nil || r.App || r.PathEntry {
		t.Fatalf("remove(otra) = %+v, %v", r, err)
	}

	r, err := remove(k, dir)
	if err != nil || !r.App || !r.PathEntry {
		t.Fatalf("remove = %+v, %v", r, err)
	}
	env, err := registry.OpenKey(registry.CURRENT_USER, k.env, registry.QUERY_VALUE)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = env.Close() }()
	path, kind, err := env.GetStringValue("Path")
	if err != nil || path != `%USERPROFILE%\bin` || kind != registry.EXPAND_SZ {
		t.Fatalf("Path = %q (tipo %d), %v", path, kind, err)
	}
	if _, err := registry.OpenKey(registry.CURRENT_USER, k.uninstall, registry.QUERY_VALUE); err == nil {
		t.Fatal("la entrada de Aplicaciones instaladas sigue")
	}

	// Idempotente.
	if r, err := remove(k, dir); err != nil || r.App || r.PathEntry {
		t.Fatalf("segunda remove = %+v, %v", r, err)
	}
}
