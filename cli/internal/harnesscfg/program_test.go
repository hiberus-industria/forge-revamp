package harnesscfg

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"testing"
)

// El daemon arranca con un PATH mínimo: los programas se buscan también donde los dejan sus
// instaladores. Nunca fuera del equipo que se le da: un test que olvida aislarse no puede
// llegar al de quien lo ejecuta.
func TestProgram(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	unix := []string{"linux", "darwin"}
	all := append(slices.Clone(unix), "windows")
	for _, c := range []struct {
		goos []string
		dir  string
	}{
		{all, ".opencode/bin"}, {all, ".local/bin"}, {all, ".bun/bin"}, {all, ".volta/bin"}, {all, ".npm-global/bin"}, {all, ".yarn/bin"},
		{unix, ".nvm/versions/node/v22.22.0/bin"}, {unix, ".local/share/fnm/node-versions/v22.22.0/installation/bin"},
		{unix, ".fnm/node-versions/v22.22.0/installation/bin"},
		{[]string{"linux"}, ".local/share/pnpm"}, {[]string{"linux"}, ".local/share/pnpm/bin"}, {[]string{"linux"}, "/home/linuxbrew/.linuxbrew/bin"},
		{unix, "/usr/local/bin"}, {[]string{"darwin"}, "/opt/homebrew/bin"}, {[]string{"darwin"}, "Library/pnpm"}, {[]string{"darwin"}, "Library/pnpm/bin"},
		{[]string{"darwin"}, "Library/Application Support/fnm/node-versions/v22.22.0/installation/bin"},
		{[]string{"windows"}, "AppData/Roaming/npm"}, {[]string{"windows"}, "scoop/shims"}, {[]string{"windows"}, "AppData/Local/mise/shims"},
		{[]string{"windows"}, "AppData/Local/Volta/bin"}, {[]string{"windows"}, "AppData/Local/pnpm"}, {[]string{"windows"}, "AppData/Local/pnpm/bin"},
		{[]string{"windows"}, "AppData/Local/Yarn/bin"}, {[]string{"windows"}, "AppData/Roaming/fnm/node-versions/v22.22.0/installation"},
		{[]string{"windows"}, ".fnm/node-versions/v22.22.0/installation"},
	} {
		for _, goos := range c.goos {
			e := programMachine(t, goos)
			dir := filepath.Join(e.UserHome, filepath.FromSlash(c.dir))
			if c.dir[0] == '/' {
				dir = e.System(filepath.FromSlash(c.dir))
			}
			want := putProgram(t, goos, dir)
			if p, ok := e.Program("tool"); !ok || p != want {
				t.Errorf("%s: Program = %q, %v; it is in %s", goos, p, ok, want)
			}
			if p, ok := (Env{GOOS: goos, Root: e.Root + "/other", UserHome: t.TempDir()}).Program("tool"); ok {
				t.Errorf("%s: found %s in another machine", goos, p)
			}
		}
	}
}

func TestProgramOrder(t *testing.T) {
	goos := runtime.GOOS
	e := programMachine(t, goos)
	// Con varias versiones de node, la última.
	node, bin := filepath.Join(e.UserHome, ".fnm", "node-versions"), filepath.Join("installation", "bin")
	if goos == "windows" {
		bin = "installation"
	}
	for _, v := range []string{"v9.11.2", "v22.22.0", "v22.3.0"} {
		putProgram(t, goos, filepath.Join(node, v, bin))
	}
	if p, ok := e.Program("tool"); !ok || filepath.Dir(p) != filepath.Join(node, "v22.22.0", bin) {
		t.Errorf("Program = %s, %v; it is not the last one", p, ok)
	}
	// El del PATH gana, pero no el de una carpeta relativa ni uno que no se puede ejecutar.
	first, second, broken := t.TempDir(), t.TempDir(), t.TempDir()
	putProgram(t, goos, second)
	if goos != "windows" {
		if err := os.WriteFile(filepath.Join(broken, "tool"), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	path := first + string(filepath.ListSeparator) + "." + string(filepath.ListSeparator) + broken + string(filepath.ListSeparator) + second
	e.Getenv = func(k string) string { return map[string]string{"PATH": path}[k] }
	t.Chdir(filepath.Dir(putProgram(t, goos, filepath.Join(t.TempDir(), "here"))))
	if p, ok := e.Program("tool"); !ok || filepath.Dir(p) != second {
		t.Errorf("Program = %s, %v; want the one in %s", p, ok, second)
	}
}

func programMachine(t *testing.T, goos string) Env {
	return Env{UserHome: t.TempDir(), GOOS: goos, Root: t.TempDir()}
}

func putProgram(t *testing.T, goos, dir string) string {
	t.Helper()
	name := "tool"
	if goos == "windows" {
		name = "tool.cmd"
	}
	p := filepath.Join(dir, name)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, nil, 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}
