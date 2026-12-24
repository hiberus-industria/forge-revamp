package update

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/control"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/service"
)

type env struct {
	u   Updater
	key ed25519.PrivateKey
	bin string
}

// newEnv instala la versión 0.3.0 en una carpeta temporal para goos.
func newEnv(t *testing.T, goos string) *env {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	must(t, err)
	dir := t.TempDir()
	h := home.At(filepath.Join(dir, "forge"))
	must(t, h.Ensure())
	bin := filepath.Join(dir, "bin")
	exe := filepath.Join(bin, "forge")
	if goos == "windows" {
		exe += ".exe"
		writeFile(t, filepath.Join(bin, service.SupervisorName), "old supervisor")
	}
	writeFile(t, exe, "old forge")
	return &env{
		key: priv, bin: bin,
		u: Updater{HTTP: http.DefaultClient, PublicKey: pub, Home: h, Exe: exe, GOOS: goos, GOARCH: "amd64", Current: "0.3.0"},
	}
}

func (e *env) release(t *testing.T, version string) *fakeRelease {
	t.Helper()
	return newRelease(t, version, e.key, map[string]map[string][]byte{
		"linux/amd64":   {"forge": []byte("new forge")},
		"windows/amd64": {"forge.exe": []byte("new forge"), service.SupervisorName: []byte("new supervisor")},
		"darwin/arm64":  {"forge": []byte("mac forge")},
	})
}

func (e *env) serve(t *testing.T, r *fakeRelease) {
	t.Helper()
	e.u.Server = r.Serve(t).URL
}

func TestUpdateReplacesTheBinaryAndSignalsRestart(t *testing.T) {
	e := newEnv(t, "linux")
	e.serve(t, e.release(t, "v0.4.0"))
	w := control.NewWatcher(e.u.Home)

	res, err := e.u.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if !res.Updated || res.From != "0.3.0" || res.To != "0.4.0" {
		t.Fatalf("result = %+v", res)
	}
	if got := readFile(t, e.u.Exe); got != "new forge" {
		t.Fatalf("binary = %q", got)
	}
	if info, _ := os.Stat(e.u.Exe); runtime.GOOS != "windows" && info.Mode().Perm()&0o100 == 0 {
		t.Fatalf("binary not executable: %v", info.Mode())
	}
	if k, ok := w.Check(); !ok || k != control.Restart {
		t.Fatal("no restart signal")
	}
	assertOnly(t, e.bin, "forge")
}

func TestUpdateOnWindowsRenamesTheBinariesInUse(t *testing.T) {
	e := newEnv(t, "windows")
	e.serve(t, e.release(t, "0.4.0"))
	sup := filepath.Join(e.bin, service.SupervisorName)
	// De actualizaciones anteriores: el CLI publicado no ponía la versión.
	for _, p := range []string{e.u.Exe + OldSuffix, sup + OldSuffix, sup + ".0.2.0" + OldSuffix} {
		writeFile(t, p, "older")
	}
	writeFile(t, filepath.Join(e.bin, "notes.old"), "") // esto no es de Forge
	writeFile(t, e.u.Exe+".bak", "")

	if _, err := e.u.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if readFile(t, e.u.Exe) != "new forge" || readFile(t, sup) != "new supervisor" {
		t.Fatal("binaries not replaced")
	}
	// Los anteriores se borran al empezar; los de ahora son los que están en uso.
	assertOnly(t, e.bin, "forge.exe", service.SupervisorName, "forge.exe.0.3.0.old", service.SupervisorName+".0.3.0.old", "notes.old", "forge.exe.bak")
	if readFile(t, e.u.Exe+".0.3.0.old") != "old forge" || readFile(t, sup+".0.3.0.old") != "old supervisor" {
		t.Fatal(".old files are not the previous binaries")
	}
	CleanOld(e.u.Exe)
	assertOnly(t, e.bin, "forge.exe", service.SupervisorName, "notes.old", "forge.exe.bak")
}

// Un apartado de la misma versión que sigue en uso no impide actualizar. No se puede
// borrar, como una carpeta con algo dentro.
func TestUpdateKeepsAnOldBinaryInUse(t *testing.T) {
	e := newEnv(t, "windows")
	e.serve(t, e.release(t, "0.4.0"))
	sup := filepath.Join(e.bin, service.SupervisorName)
	inUse := sup + ".0.3.0" + OldSuffix
	writeFile(t, filepath.Join(inUse, "x"), "")
	writeFile(t, filepath.Join(sup+".0.3.0-2"+OldSuffix, "x"), "")
	if _, err := e.u.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if readFile(t, sup) != "new supervisor" || readFile(t, sup+".0.3.0-3"+OldSuffix) != "old supervisor" {
		t.Fatal("the supervisor was not replaced")
	}
	CleanOld(e.u.Exe)
	assertOnly(t, e.bin, "forge.exe", service.SupervisorName, filepath.Base(inUse), service.SupervisorName+".0.3.0-2"+OldSuffix)
}

// Una actualización cortada entre los dos binarios (apagado, proceso matado) la termina
// la siguiente: forge.exe es el último que cambia, así que aún dice la versión anterior.
func TestUpdateFinishesAnInterruptedOne(t *testing.T) {
	sup := func(e *env) string { return filepath.Join(e.bin, service.SupervisorName) }
	for name, cut := range map[string]func(e *env){
		"the guard aside":    func(e *env) { must(t, os.Rename(sup(e), sup(e)+".0.3.0"+OldSuffix)) },
		"the guard replaced": func(e *env) { writeFile(t, sup(e), "new supervisor") },
	} {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t, "windows")
			e.serve(t, e.release(t, "0.4.0"))
			cut(e)
			res, err := e.u.Run(context.Background())
			if err != nil || !res.Updated || readFile(t, e.u.Exe) != "new forge" || readFile(t, sup(e)) != "new supervisor" {
				t.Fatalf("%+v, %v", res, err)
			}
		})
	}
	// Y el corte siempre deja un forge.exe anterior si falta algo por cambiar.
	bins := newEnv(t, "windows").u.binaries()
	if last := bins[len(bins)-1]; last.name != "forge.exe" {
		t.Errorf("the last one is %s", last.name)
	}
}

// Si el segundo binario no se puede poner, vuelve el primero.
func TestInstallRollsBack(t *testing.T) {
	e := newEnv(t, "windows")
	staged := map[string]string{service.SupervisorName: filepath.Join(e.bin, "a"), "forge.exe": filepath.Join(e.bin, "missing")}
	writeFile(t, staged[service.SupervisorName], "new supervisor")
	if err := install(e.u.binaries(), staged, true, "0.3.0"); err == nil {
		t.Fatal("must fail")
	}
	if readFile(t, e.u.Exe) != "old forge" || readFile(t, filepath.Join(e.bin, service.SupervisorName)) != "old supervisor" {
		t.Fatal("the previous binaries are not back")
	}
	assertOnly(t, e.bin, "forge.exe", service.SupervisorName)
}

// Fuera de Windows Forge no deja ninguno: lo que haya es de la persona.
func TestOldBinariesOnlyOnWindows(t *testing.T) {
	e := newEnv(t, "linux")
	writeFile(t, e.u.Exe+".1.old", "")
	if got := OldBinaries(e.u.Exe); len(got) != 0 {
		t.Fatalf("%v", got)
	}
}

func TestUpdateUpToDateDoesNothing(t *testing.T) {
	e := newEnv(t, "linux")
	e.serve(t, e.release(t, "0.3.0"))
	w := control.NewWatcher(e.u.Home)
	res, err := e.u.Run(context.Background())
	if err != nil || res.Updated {
		t.Fatalf("res = %+v, err = %v", res, err)
	}
	if readFile(t, e.u.Exe) != "old forge" {
		t.Fatal("binary changed")
	}
	if _, ok := w.Check(); ok {
		t.Fatal("restart signalled")
	}
}

// Nada se instala sin una firma válida de checksums.txt ni con un archivo
// que no coincide con su SHA-256 (F117).
func TestUpdateRejectsUnsignedOrTamperedReleases(t *testing.T) {
	cases := map[string]struct {
		tamper func(e *env, r *fakeRelease)
		want   error
	}{
		"no signature": {func(_ *env, r *fakeRelease) { delete(r.Files, SignatureFile) }, ErrSignature},
		"other key": {func(_ *env, r *fakeRelease) {
			_, other, _ := ed25519.GenerateKey(rand.Reader)
			r.Resign(other)
		}, ErrSignature},
		"checksums changed after signing": {func(_ *env, r *fakeRelease) {
			r.Files[ChecksumsFile] = append(r.Files[ChecksumsFile], []byte("0000  extra\n")...)
		}, ErrSignature},
		"archive changed": {func(_ *env, r *fakeRelease) {
			n := ArchiveName(r.Version, "linux", "amd64")
			r.Files[n] = append([]byte{}, r.Files[n]...)
			r.Files[n][len(r.Files[n])-1] ^= 0xff
		}, ErrChecksum},
		"no build for this platform": {func(e *env, r *fakeRelease) {
			delete(r.Files, ArchiveName(r.Version, "linux", "amd64"))
			r.Resign(e.key)
		}, ErrNoAsset},
		"archive without the binary": {func(e *env, r *fakeRelease) {
			r.Files[ArchiveName(r.Version, "linux", "amd64")] = tarGzOf(t, map[string][]byte{"other": []byte("x")})
			r.Resign(e.key)
		}, ErrNoAsset},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t, "linux")
			r := e.release(t, "0.4.0")
			c.tamper(e, r)
			e.serve(t, r)
			w := control.NewWatcher(e.u.Home)
			_, err := e.u.Run(context.Background())
			if !errors.Is(err, c.want) {
				t.Fatalf("err = %v, want %v", err, c.want)
			}
			if readFile(t, e.u.Exe) != "old forge" {
				t.Fatal("binary changed")
			}
			if _, ok := w.Check(); ok {
				t.Fatal("restart signalled")
			}
			assertOnly(t, e.bin, "forge")
		})
	}
}

func TestUpdateWithoutKeyNeverInstalls(t *testing.T) {
	e := newEnv(t, "linux")
	e.serve(t, e.release(t, "0.4.0"))
	e.u.PublicKey = nil
	if _, err := e.u.Run(context.Background()); !errors.Is(err, ErrSignature) {
		t.Fatalf("err = %v", err)
	}
}

func TestUpdateDevBuild(t *testing.T) {
	e := newEnv(t, "linux")
	e.serve(t, e.release(t, "0.4.0"))
	e.u.Current = "dev"
	if _, err := e.u.Run(context.Background()); !errors.Is(err, ErrDevBuild) {
		t.Fatalf("err = %v", err)
	}
}

func TestUpdateIsExclusive(t *testing.T) {
	e := newEnv(t, "linux")
	e.serve(t, e.release(t, "0.4.0"))
	lock, err := service.TryLock(e.u.Home.UpdateLock())
	must(t, err)
	defer func() { _ = lock.Unlock() }()
	if _, err := e.u.Run(context.Background()); !errors.Is(err, ErrBusy) {
		t.Fatalf("err = %v", err)
	}
}

func TestArchiveName(t *testing.T) {
	if got := ArchiveName("v1.2.3", "windows", "amd64"); got != "forge_1.2.3_windows_amd64.zip" {
		t.Fatal(got)
	}
	if got := ArchiveName("1.2.3", "darwin", "arm64"); got != "forge_1.2.3_darwin_arm64.tar.gz" {
		t.Fatal(got)
	}
}

func TestEmbeddedPublicKeyIsValid(t *testing.T) {
	if len(PublicKey()) != ed25519.PublicKeySize {
		t.Fatal("bad key")
	}
}

func assertOnly(t *testing.T, dir string, names ...string) {
	t.Helper()
	entries, err := os.ReadDir(dir)
	must(t, err)
	want := map[string]bool{}
	for _, n := range names {
		want[n] = true
	}
	for _, e := range entries {
		if !want[e.Name()] {
			t.Errorf("unexpected file left in %s: %s", dir, e.Name())
		}
		delete(want, e.Name())
	}
	for n := range want {
		t.Errorf("missing %s", n)
	}
}

func writeFile(t *testing.T, p, s string) {
	t.Helper()
	must(t, os.MkdirAll(filepath.Dir(p), 0o755))
	must(t, os.WriteFile(p, []byte(s), 0o755))
}

func readFile(t *testing.T, p string) string {
	t.Helper()
	b, err := os.ReadFile(p)
	must(t, err)
	return string(b)
}
