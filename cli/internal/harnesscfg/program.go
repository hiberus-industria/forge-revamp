package harnesscfg

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"

	"github.com/hiberus-industria/forge/cli/internal/semver"
)

// Program busca el binario de una herramienta: en el PATH de Env y donde lo dejan los
// instaladores, porque el daemon arranca con un PATH mínimo (launchd) o con el que había
// al instalarlo. No mira nada del proceso: un test con su home no encuentra el del equipo.
func (e Env) Program(name string) (string, bool) {
	names := []string{name}
	if e.GOOS == "windows" {
		names = []string{name + ".exe", name + ".cmd", name + ".bat"}
	}
	for _, dir := range append(filepath.SplitList(e.Var("PATH")), e.programDirs()...) {
		if !filepath.IsAbs(dir) { // también la entrada vacía: sería la carpeta de trabajo
			continue
		}
		for _, n := range names {
			p := filepath.Join(dir, n)
			// Windows no tiene permiso de ejecución: ahí nunca lo dice.
			if info, err := os.Stat(p); err == nil && info.Mode().IsRegular() && (runtime.GOOS == "windows" || e.GOOS == "windows" || info.Mode()&0o111 != 0) {
				return p, true
			}
		}
	}
	return "", false
}

// programDirs son las carpetas de los instaladores conocidos.
func (e Env) programDirs() []string {
	if e.UserHome == "" {
		return nil
	}
	in := func(parts ...string) string { return filepath.Join(append([]string{e.UserHome}, parts...)...) }
	dirs := []string{
		in(".opencode", "bin"), // el instalador de opencode
		in(".local", "bin"), in(".bun", "bin"), in(".local", "share", "mise", "shims"),
		in(".volta", "bin"), in(".npm-global", "bin"), in(".yarn", "bin"),
	}
	switch e.GOOS {
	case "windows": // la de Chocolatey no: ya está en el PATH, y si falta puede crearla cualquiera
		dirs = append(dirs, in("scoop", "shims"), in("AppData", "Roaming", "npm"), in("AppData", "Local", "mise", "shims"),
			in("AppData", "Local", "Volta", "bin"), in("AppData", "Local", "pnpm"), in("AppData", "Local", "pnpm", "bin"), in("AppData", "Local", "Yarn", "bin"))
		// Con fnm, npm deja los globales junto a node.exe. El nvm de Windows sí está en el PATH.
		dirs = append(dirs, nodeBins(in("AppData", "Roaming", "fnm", "node-versions"), "installation")...)
		return append(dirs, nodeBins(in(".fnm", "node-versions"), "installation")...)
	case "darwin":
		dirs = append(dirs, e.System("/opt/homebrew/bin"), e.System("/usr/local/bin"), in("Library", "pnpm"), in("Library", "pnpm", "bin"))
		dirs = append(dirs, nodeBins(in("Library", "Application Support", "fnm", "node-versions"), "installation", "bin")...)
	default:
		dirs = append(dirs, e.System("/home/linuxbrew/.linuxbrew/bin"), e.System("/usr/local/bin"), in(".local", "share", "pnpm"), in(".local", "share", "pnpm", "bin"))
	}
	dirs = append(dirs, nodeBins(in(".local", "share", "fnm", "node-versions"), "installation", "bin")...)
	dirs = append(dirs, nodeBins(in(".fnm", "node-versions"), "installation", "bin")...) // la de versiones antiguas
	return append(dirs, nodeBins(in(".nvm", "versions", "node"), "bin")...)
}

// nodeBins son las carpetas de npm global de cada versión de node que hay en dir, la
// última primero. No se sabe cuál usa la persona.
func nodeBins(dir string, bin ...string) (out []string) {
	versions, _ := os.ReadDir(dir) // si no está, no hay ninguna
	slices.SortStableFunc(versions, func(x, y os.DirEntry) int {
		c, _ := semver.Compare(y.Name(), x.Name())
		return c
	})
	for _, v := range versions {
		out = append(out, filepath.Join(append([]string{dir, v.Name()}, bin...)...))
	}
	return out
}
