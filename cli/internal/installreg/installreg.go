// Package installreg deshace lo que install.ps1 registra en Windows (08 §
// Instalación en un comando): la carpeta de Forge en el PATH del usuario
// (HKCU\Environment) y la entrada de «Aplicaciones instaladas»
// (HKCU\…\Uninstall\Forge). forge uninstall lo quita y forge update mantiene
// al día la versión que muestra Windows. En macOS y Linux el instalador no
// registra nada y todo es no-op.
package installreg

import "strings"

// Report es lo que se quitó.
type Report struct {
	// PathEntry: la carpeta salió del PATH del usuario.
	PathEntry bool
	// App: se borró la entrada de «Aplicaciones instaladas».
	App bool
}

// keys son las claves de HKCU que toca el instalador; los tests usan otras.
type keys struct {
	env       string
	uninstall string
}

var defaultKeys = keys{
	env:       `Environment`,
	uninstall: `Software\Microsoft\Windows\CurrentVersion\Uninstall\Forge`,
}

// Remove quita dir del PATH del usuario y la entrada de «Aplicaciones
// instaladas» si es la de esta carpeta (otra instalación no se toca).
func Remove(dir string) (Report, error) { return remove(defaultKeys, dir) }

// SetVersion pone version en la entrada de «Aplicaciones instaladas» de dir,
// si existe (tras forge update).
func SetVersion(dir, version string) error { return setVersion(defaultKeys, dir, version) }

// removePathEntry quita dir de una lista PATH (separada por «;»), sin
// distinguir mayúsculas ni la barra final, como Windows. ok = estaba.
func removePathEntry(path, dir string) (string, bool) {
	want := normalizeDir(dir)
	var kept []string
	found := false
	for _, e := range strings.Split(path, ";") {
		if e == "" {
			continue
		}
		if normalizeDir(e) == want {
			found = true
			continue
		}
		kept = append(kept, e)
	}
	return strings.Join(kept, ";"), found
}

func normalizeDir(d string) string {
	return strings.ToLower(strings.TrimRight(strings.TrimSpace(d), `\/`))
}
