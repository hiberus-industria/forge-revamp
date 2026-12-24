package vscode

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/jsonc"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

const outfile = "/home/ana/forge/telemetry/vscode/copilot-chat.jsonl"

// userSettings tiene comentarios de línea y de bloque, una clave de Forge
// comentada (no cuenta) y coma final.
const userSettings = `{
  // Tema de la persona
  "workbench.colorTheme": "Default Dark Modern",
  /* bloque
     de varias líneas */
  "editor.fontSize": 14,
  // "github.copilot.chat.otel.enabled": true,
  "github.copilot.chat.otel.exporterType": "otlp-http", // valor de otro
}
`

func write(t *testing.T, p, s string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(s), 0o600); err != nil {
		t.Fatal(err)
	}
}

func read(t *testing.T, p string) string {
	t.Helper()
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func apply(t *testing.T, p string) bool {
	t.Helper()
	changed, err := ApplySettings(p, outfile)
	if err != nil {
		t.Fatal(err)
	}
	return changed
}

// effective son las claves del JSONC resultante (la última gana); un objeto o una lista,
// «<composite>».
func effective(t *testing.T, s string) map[string]any {
	t.Helper()
	d, err := jsonc.Parse([]byte(s))
	if err != nil {
		t.Fatalf("result is not valid JSONC: %v\n%s", err, s)
	}
	v, _ := d.Get()
	out := map[string]any{}
	for k, v := range v.(map[string]any) {
		switch v := v.(type) {
		case string:
			out[k] = v
		case map[string]any, []any:
			out[k] = "<composite>"
		default:
			out[k] = fmt.Sprint(v)
		}
	}
	return out
}

func TestApplySettingsTwiceKeepsCommentsAndDoesNotDuplicate(t *testing.T) {
	p := filepath.Join(t.TempDir(), "settings.json")
	write(t, p, userSettings)

	if !apply(t, p) {
		t.Fatal("first apply: changed = false")
	}
	first := read(t, p)
	for _, keep := range []string{
		"// Tema de la persona", "/* bloque\n     de varias líneas */",
		`// "github.copilot.chat.otel.enabled": true,`, "// valor de otro",
		`"editor.fontSize": 14,`,
	} {
		if !strings.Contains(first, keep) {
			t.Errorf("lost %q:\n%s", keep, first)
		}
	}
	for _, k := range []string{KeyEnabled, KeyExporterType, KeyOutfile, KeyCaptureContent} {
		n := 0
		for _, l := range strings.Split(first, "\n") {
			if l = strings.TrimSpace(l); strings.HasPrefix(l, `"`+k+`"`) {
				n++
			}
		}
		if n != 1 {
			t.Errorf("%s appears %d times outside comments (want 1):\n%s", k, n, first)
		}
	}
	if !strings.Contains(first, `"github.copilot.chat.otel.exporterType": "file", // valor de otro`) {
		t.Errorf("end-of-line comment moved away from its member:\n%s", first)
	}
	if strings.Contains(first, "agentHost") {
		t.Errorf("Forge must never write chat.agentHost.otel.* (D60):\n%s", first)
	}
	got := effective(t, first)
	want := map[string]any{KeyEnabled: "true", KeyExporterType: "file", KeyOutfile: outfile, KeyCaptureContent: "false"}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("%s = %v, want %v", k, got[k], v)
		}
	}
	// Formato: sangrado del fichero, coma final conservada, '}' en su línea.
	if !strings.Contains(first, "\n  \""+KeyEnabled+"\": true,") {
		t.Errorf("added key without the file's indentation:\n%s", first)
	}
	if !strings.HasSuffix(first, ",\n}\n") {
		t.Errorf("trailing comma or closing brace changed:\n%s", first)
	}

	info1, _ := os.Stat(p)
	time.Sleep(20 * time.Millisecond)
	if apply(t, p) {
		t.Fatal("second apply: changed = true")
	}
	info2, _ := os.Stat(p)
	if second := read(t, p); second != first || !info2.ModTime().Equal(info1.ModTime()) {
		t.Error("second apply rewrote the file")
	}
}

func TestApplySettingsBackupKeepsTheOriginalBeforeForge(t *testing.T) {
	p := filepath.Join(t.TempDir(), "settings.json")
	write(t, p, userSettings)
	apply(t, p)
	if got := read(t, p+textfile.BackupSuffix); got != userSettings {
		t.Fatalf("backup = %q, want the original", got)
	}
	// Con algo de Forge en el fichero, no cambia.
	write(t, p, strings.Replace(read(t, p), `"file"`, `"console"`, 1))
	if !apply(t, p) || read(t, p+textfile.BackupSuffix) != userSettings {
		t.Fatal("backup overwritten with Forge's settings inside")
	}
	// Sin nada de Forge, es la del último fichero así.
	write(t, p, `{"editor.fontSize": 12}`)
	apply(t, p)
	if got := read(t, p+textfile.BackupSuffix); got != `{"editor.fontSize": 12}` {
		t.Fatalf("stale backup: %q", got)
	}
}

func TestApplySettingsKeepsPermissions(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX permissions")
	}
	p := filepath.Join(t.TempDir(), "settings.json")
	write(t, p, userSettings) // 0600
	apply(t, p)
	if info, _ := os.Stat(p); info.Mode().Perm() != 0o600 {
		t.Fatalf("perm = %v, want 0600", info.Mode().Perm())
	}
}

func TestApplySettingsFixesADifferentValue(t *testing.T) {
	p := filepath.Join(t.TempDir(), "settings.json")
	write(t, p, `{
	"github.copilot.chat.otel.enabled": false,
	"github.copilot.chat.otel.outfile": "/tmp/otro.jsonl",
	"github.copilot.chat.otel.captureContent": true
}`)
	apply(t, p)
	s := read(t, p)
	got := effective(t, s)
	if got[KeyEnabled] != "true" || got[KeyOutfile] != outfile || got[KeyCaptureContent] != "false" {
		t.Fatalf("values not fixed: %v", got)
	}
	// Tabuladores del fichero y sin coma final (no la tenía).
	if !strings.Contains(s, "\n\t\""+KeyExporterType+"\": \"file\"\n}") {
		t.Errorf("added key ignores the file's format:\n%s", s)
	}
	st, err := CheckSettings(p, outfile)
	if err != nil || !st.OK() {
		t.Fatalf("CheckSettings after apply = %+v, %v", st, err)
	}
}

func TestApplySettingsCreatesMissingOrEmptyFile(t *testing.T) {
	for name, content := range map[string]*string{"missing": nil, "empty": new(string)} {
		t.Run(name, func(t *testing.T) {
			p := filepath.Join(t.TempDir(), "Code", "User", "settings.json")
			if content != nil {
				write(t, p, *content)
			}
			if !apply(t, p) {
				t.Fatal("changed = false")
			}
			s := read(t, p)
			if got := effective(t, s); got[KeyEnabled] != "true" || got[KeyOutfile] != outfile {
				t.Fatalf("not configured:\n%s", s)
			}
			if !strings.HasPrefix(s, "{\n    \""+KeyEnabled) {
				t.Errorf("unexpected layout:\n%s", s)
			}
			_, err := os.Stat(p + textfile.BackupSuffix)
			if content == nil && err == nil {
				t.Error("backup of a file that did not exist")
			}
			if apply(t, p) {
				t.Error("second apply changed the file")
			}
		})
	}
}

func TestApplySettingsInvalidJSONCLeavesFileUntouched(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "settings.json")
	bad := `{ "editor.fontSize": 14 "x": }`
	write(t, p, bad)
	_, err := ApplySettings(p, outfile)
	if manual, ok := errors.AsType[*harnesscfg.ManualError](err); !ok || manual.Help() != "Corrige "+p+" (línea 1), que Forge no entiende, y ejecuta forge doctor --fix" {
		t.Fatalf("err = %v", err)
	}
	if read(t, p) != bad {
		t.Fatal("invalid file modified")
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 1 {
		t.Fatalf("left extra files: %v", entries)
	}
	if _, err := CheckSettings(p, outfile); err == nil {
		t.Fatal("CheckSettings: want error for invalid JSONC")
	}
}

func TestApplySettingsKeepsBOMAndCRLF(t *testing.T) {
	p := filepath.Join(t.TempDir(), "settings.json")
	write(t, p, "\uFEFF{\r\n  \"editor.fontSize\": 14\r\n}\r\n")
	apply(t, p)
	s := read(t, p)
	if !strings.HasPrefix(s, "\uFEFF{") {
		t.Error("BOM lost")
	}
	if strings.Contains(strings.ReplaceAll(s, "\r\n", ""), "\n") {
		t.Errorf("mixed line endings: %q", s)
	}
	if apply(t, p) {
		t.Error("second apply changed the file")
	}
}

func TestApplySettingsFollowsSymlink(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlinks need privileges on Windows")
	}
	dir := t.TempDir()
	target := filepath.Join(dir, "dotfiles", "settings.json")
	write(t, target, `{}`)
	link := filepath.Join(dir, "settings.json")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	apply(t, link)
	if info, err := os.Lstat(link); err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Fatal("symlink replaced by a regular file")
	}
	if got := effective(t, read(t, target)); got[KeyEnabled] != "true" {
		t.Fatal("target not configured")
	}
}

func TestCheckSettings(t *testing.T) {
	dir := t.TempDir()
	st, err := CheckSettings(filepath.Join(dir, "none.json"), outfile)
	if err != nil || len(st.Missing) != 4 || st.OK() {
		t.Fatalf("missing file: %+v, %v", st, err)
	}
	p := filepath.Join(dir, "settings.json")
	write(t, p, userSettings)
	st, err = CheckSettings(p, outfile)
	if err != nil {
		t.Fatal(err)
	}
	if len(st.Missing) != 3 || len(st.Different) != 1 || st.Different[0] != KeyExporterType {
		t.Fatalf("status = %+v", st)
	}
	apply(t, p)
	write(t, p, read(t, p)[:len(read(t, p))-2]+"\n  \"chat.agentHost.otel.enabled\": true\n}\n")
	st, err = CheckSettings(p, outfile)
	if err != nil || len(st.Forbidden) != 1 || st.OK() {
		t.Fatalf("agent host enabled: %+v, %v", st, err)
	}
}

func TestPaths(t *testing.T) {
	getenv := func(m map[string]string) func(string) string { return func(k string) string { return m[k] } }
	cases := []struct {
		goos, home string
		env        map[string]string
		want       string
	}{
		{"windows", `C:\Users\ana`, map[string]string{"APPDATA": `C:\Users\ana\AppData\Roaming`}, `C:\Users\ana\AppData\Roaming\Code\User\settings.json`},
		{"windows", `C:\Users\ana`, nil, `C:\Users\ana\AppData\Roaming\Code\User\settings.json`},
		{"darwin", "/Users/ana", nil, "/Users/ana/Library/Application Support/Code/User/settings.json"},
		{"linux", "/home/ana", nil, "/home/ana/.config/Code/User/settings.json"},
		{"linux", "/home/ana", map[string]string{"XDG_CONFIG_HOME": "/cfg"}, "/cfg/Code/User/settings.json"},
	}
	for _, c := range cases {
		if got := SettingsPath(c.goos, c.home, getenv(c.env)); got != c.want {
			t.Errorf("SettingsPath(%s) = %q, want %q", c.goos, got, c.want)
		}
	}
	if got := OutFile("windows", `C:\Users\ana\forge`); got != `C:\Users\ana\forge\telemetry\vscode\copilot-chat.jsonl` {
		t.Errorf("windows OutFile = %q", got)
	}
	if got := OutFile("linux", "/home/ana/forge"); got != "/home/ana/forge/telemetry/vscode/copilot-chat.jsonl" {
		t.Errorf("linux OutFile = %q", got)
	}
	if _, ok := ServerEnvSetupPath("linux", "/home/ana", getenv(nil)); ok {
		t.Error("server-env-setup outside WSL")
	}
	if _, ok := ServerEnvSetupPath("windows", `C:\Users\ana`, getenv(map[string]string{"WSL_DISTRO_NAME": "x"})); ok {
		t.Error("server-env-setup on windows")
	}
	got, ok := ServerEnvSetupPath("linux", "/home/ana", getenv(map[string]string{"WSL_DISTRO_NAME": "Ubuntu"}))
	if !ok || got != "/home/ana/.vscode-server/server-env-setup" {
		t.Errorf("ServerEnvSetupPath = %q, %v", got, ok)
	}
}

func TestWindowsOutfileIsAValidJSONString(t *testing.T) {
	p := filepath.Join(t.TempDir(), "settings.json")
	win := OutFile("windows", `C:\Users\ana\forge`)
	if _, err := ApplySettings(p, win); err != nil {
		t.Fatal(err)
	}
	if got := effective(t, read(t, p)); got[KeyOutfile] != win {
		t.Fatalf("outfile = %v, want %v", got[KeyOutfile], win)
	}
}

// testExe es el binario forge de la distro en los tests de server-env-setup.
const testExe = "/home/ana/.local/bin/forge"

func TestServerEnv(t *testing.T) {
	p := filepath.Join(t.TempDir(), ".vscode-server", "server-env-setup")
	const before = "# de la persona\nexport FOO=1\n"
	const after = "export BAR=2\n"

	// Fichero nuevo: se crea con el directorio y 0644.
	changed, err := ApplyServerEnv(p, outfile, testExe)
	if err != nil || !changed {
		t.Fatalf("create: %v, %v", changed, err)
	}
	if runtime.GOOS != "windows" {
		if info, _ := os.Stat(p); info.Mode().Perm() != 0o644 {
			t.Errorf("perm = %v, want 0644", info.Mode().Perm())
		}
	}
	if got := read(t, p); got != serverEnvBlock(outfile, testExe) {
		t.Fatalf("new file = %q", got)
	}

	// Con líneas ajenas y un bloque viejo: se sustituye en su sitio.
	old := strings.Replace(serverEnvBlock("/viejo/path.jsonl", testExe), "CAPTURE_CONTENT=false", "CAPTURE_CONTENT=true", 1)
	write(t, p, before+old+after)
	if changed, err = ApplyServerEnv(p, outfile, testExe); err != nil || !changed {
		t.Fatalf("replace: %v, %v", changed, err)
	}
	got := read(t, p)
	if got != before+serverEnvBlock(outfile, testExe)+after {
		t.Fatalf("replaced file:\n%s", got)
	}
	if strings.Count(got, textfile.ShellMarkers.Start) != 1 {
		t.Fatal("block duplicated")
	}
	if got := read(t, p+textfile.BackupSuffix); got != before+after {
		t.Fatalf("backup = %q", got)
	}
	if changed, err = ApplyServerEnv(p, outfile, testExe); err != nil || changed {
		t.Fatalf("second apply: %v, %v", changed, err)
	}
	if st, err := CheckServerEnv(p, outfile, testExe); err != nil || !st.OK() {
		t.Fatalf("check: %+v, %v", st, err)
	}
	if st, _ := CheckServerEnv(p, "/otra.jsonl", testExe); len(st.Different) != 1 {
		t.Fatalf("check other outfile: %+v", st)
	}

	// Sin bloque y sin '\n' final: se añade al final en su propia línea.
	write(t, p, "export FOO=1")
	if st, _ := CheckServerEnv(p, outfile, testExe); len(st.Missing) != 1 {
		t.Fatalf("check without block: %+v", st)
	}
	if _, err := ApplyServerEnv(p, outfile, testExe); err != nil {
		t.Fatal(err)
	}
	if got := read(t, p); got != "export FOO=1\n"+serverEnvBlock(outfile, testExe) {
		t.Fatalf("appended:\n%s", got)
	}
}

func TestServerEnvBrokenMarkersAreAnError(t *testing.T) {
	p := filepath.Join(t.TempDir(), "server-env-setup")
	bad := "export FOO=1\n" + textfile.ShellMarkers.Start + "\nexport X=1\n"
	write(t, p, bad)
	_, err := ApplyServerEnv(p, outfile, testExe)
	if manual, ok := errors.AsType[*harnesscfg.ManualError](err); !ok || !strings.HasPrefix(manual.Help(), "Quita el bloque «"+textfile.ShellMarkers.Start+"» de "+p) {
		t.Fatalf("err = %v", err)
	}
	if read(t, p) != bad {
		t.Fatal("file modified")
	}
}

func TestServerEnvQuotesThePath(t *testing.T) {
	b := serverEnvBlock("/home/o'neil/forge/x.jsonl", testExe)
	if !strings.Contains(b, `COPILOT_OTEL_FILE_EXPORTER_PATH='/home/o'\''neil/forge/x.jsonl'`) {
		t.Fatalf("bad quoting:\n%s", b)
	}
	if !bytes.Contains([]byte(b), []byte("COPILOT_OTEL_CAPTURE_CONTENT=false")) {
		t.Fatal("capture content must be false")
	}
	if !strings.Contains(b, `[ -x '/home/ana/.local/bin/forge' ] && ('/home/ana/.local/bin/forge' daemon --ensure >/dev/null 2>&1 &)`) {
		t.Fatalf("daemon --ensure line must use the absolute binary:\n%s", b)
	}
}

func TestApplySettingsEndOfLineCommentWithoutTrailingComma(t *testing.T) {
	p := filepath.Join(t.TempDir(), "settings.json")
	write(t, p, "{\n  \"editor.fontSize\": 14 // grande\n  // al final\n}\n")
	apply(t, p)
	s := read(t, p)
	if !strings.HasPrefix(s, "{\n  \"editor.fontSize\": 14, // grande\n  \""+KeyEnabled+"\": true,") {
		t.Errorf("comment or comma misplaced:\n%s", s)
	}
	if !strings.HasSuffix(s, "\": false\n  // al final\n}\n") {
		t.Errorf("own-line comment before '}' moved:\n%s", s)
	}
	effective(t, s)
}
