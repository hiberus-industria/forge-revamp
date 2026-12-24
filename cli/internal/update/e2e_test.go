package update

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/config"
	"github.com/hiberus-industria/forge/cli/internal/control"
	"github.com/hiberus-industria/forge/cli/internal/guard/guardtest"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/receiver"
	"github.com/hiberus-industria/forge/cli/internal/service"
)

// Aceptación de P1.6b: con el daemon corriendo, forge update contra un
// servidor de descargas falso termina sin errores y el daemon queda en la
// versión nueva. Compila binarios reales (v0.1.0 instalado, v0.2.0
// publicado) con una clave de prueba. En Windows arranca el guardián, como
// la clave Run; no se ejecuta desde WSL (el antivirus bloquea los .exe de
// \\wsl.localhost): lo hace la CI.
func TestUpdateEndToEnd(t *testing.T) {
	if testing.Short() {
		t.Skip("builds binaries")
	}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	must(t, err)
	dir := t.TempDir()
	bin := filepath.Join(dir, "bin")
	exe := filepath.Join(bin, "forge"+exeSuffix())
	sup := filepath.Join(bin, service.SupervisorName)
	key := base64.StdEncoding.EncodeToString(pub)

	// Instalado: 0.1.0. Publicado: 0.2.0.
	build(t, "0.1.0", key, exe, sup)
	next := filepath.Join(dir, "next")
	nextExe := filepath.Join(next, "forge"+exeSuffix())
	build(t, "0.2.0", key, nextExe, filepath.Join(next, service.SupervisorName))
	bins := map[string][]byte{"forge" + exeSuffix(): readBytes(t, nextExe)}
	if runtime.GOOS == "windows" {
		bins[service.SupervisorName] = readBytes(t, filepath.Join(next, service.SupervisorName))
	}
	srv := newRelease(t, "0.2.0", priv, map[string]map[string][]byte{runtime.GOOS + "/" + runtime.GOARCH: bins}).Serve(t)

	h := home.At(filepath.Join(dir, "forge"))
	must(t, h.Ensure())
	// El servidor va en config.toml: los procesos de fondo no heredan FORGE_SERVER_URL.
	must(t, config.SaveServerURL(h.Config(), srv.URL))
	env := append(os.Environ(), home.DevEnv+"="+h.Root(), config.ServerURLEnv+"=", "OTEL_EXPORTER_OTLP_ENDPOINT=")

	// El daemon (o el guardián en Windows) en marcha con 0.1.0.
	var proc *exec.Cmd
	if runtime.GOOS == "windows" {
		proc = exec.Command(sup)
	} else {
		proc = exec.Command(exe, "daemon")
	}
	proc.Env = env
	must(t, proc.Start())
	t.Cleanup(func() {
		_ = control.Send(h, control.Stop)
		done := make(chan struct{})
		go func() { _ = proc.Wait(); close(done) }()
		select {
		case <-done:
		case <-time.After(40 * time.Second):
			_ = proc.Process.Kill()
		}
	})
	waitVersion(t, h, "0.1.0")

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, "update")
	cmd.Env = env
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("forge update: %v\n%s", err, out)
	}
	if !strings.Contains(string(out), "0.1.0 → 0.2.0") || !strings.Contains(string(out), "El daemon ya corre con 0.2.0") {
		t.Fatalf("output:\n%s", out)
	}
	info := waitVersion(t, h, "0.2.0")
	if runtime.GOOS != "windows" && info.PID != proc.Process.Pid {
		t.Errorf("daemon pid %d, want the same process re-executed (%d)", info.PID, proc.Process.Pid)
	}
	v, err := exec.Command(exe, "version").CombinedOutput()
	if err != nil || strings.TrimSpace(string(v)) != "forge 0.2.0" {
		t.Fatalf("installed binary: %q, %v", v, err)
	}

	// Una segunda vez no hay nada que hacer.
	cmd = exec.CommandContext(ctx, exe, "update")
	cmd.Env = env
	if out, err := cmd.CombinedOutput(); err != nil || !strings.Contains(string(out), "Ya tienes la última versión") {
		t.Fatalf("second update: %v\n%s", err, out)
	}
}

// Dos actualizaciones seguidas a mitad de sesión, con el guardián en marcha: no se
// cierra el puerto, no se pierde nada y la segunda no tropieza con el binario apartado
// por la primera, desde el que sigue corriendo el guardián. También desde el CLI
// publicado, que no tenía guardián: FORGE_PUBLISHED_CLI es la carpeta cli/ de su
// código, y la CI la saca de su etiqueta.
func TestUpdateTwiceUnderTraffic(t *testing.T) {
	if testing.Short() {
		t.Skip("builds binaries")
	}
	t.Run("from this version", func(t *testing.T) { updateTwice(t, ".", "0.7.0") })
	t.Run("from the published one", func(t *testing.T) {
		src := os.Getenv("FORGE_PUBLISHED_CLI")
		if src == "" {
			t.Skip("FORGE_PUBLISHED_CLI is not set")
		}
		updateTwice(t, src, "0.6.0")
	})
}

func updateTwice(t *testing.T, src, first string) {
	published := src != "."
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	must(t, err)
	key := base64.StdEncoding.EncodeToString(pub)
	dir := t.TempDir()
	exe := filepath.Join(dir, "bin", "forge"+exeSuffix())
	sup := filepath.Join(filepath.Dir(exe), service.SupervisorName)
	buildFrom(t, src, first, key, exe, sup)

	h := home.At(filepath.Join(dir, "forge"))
	must(t, h.Ensure())
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	must(t, err)
	signals := &guardtest.Signals{Home: h, Port: l.Addr().(*net.TCPAddr).Port}
	must(t, l.Close())
	must(t, config.SaveTelemetryPort(h.Config(), signals.Port))
	must(t, config.SaveServerURL(h.Config(), "http://127.0.0.1:1"))
	// Fuera de Windows, en lo que parece una distro de WSL: ahí el guardián es forge guard.
	env := append(os.Environ(), home.DevEnv+"="+h.Root(), config.ServerURLEnv+"=", "OTEL_EXPORTER_OTLP_ENDPOINT=",
		"WSL_DISTRO_NAME=test", "HOME="+dir, "USERPROFILE="+dir, "XDG_CONFIG_HOME=")
	forge := func(args ...string) string {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()
		cmd := exec.CommandContext(ctx, exe, args...)
		cmd.Env = env
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("forge %v: %v\n%s", args, err, out)
		}
		return string(out)
	}

	args := []string{exe, service.GuardCommand}
	switch {
	case runtime.GOOS == "windows":
		args = []string{sup}
	case published:
		args = []string{exe, "daemon"}
	}
	proc := exec.Command(args[0], args[1:]...)
	proc.Env = env
	must(t, proc.Start())
	gone := make(chan struct{})
	go func() { _ = proc.Wait(); close(gone) }()
	t.Cleanup(func() {
		must(t, control.Send(h, control.Stop))
		for _, l := range []string{h.SupervisorLock(), h.ReceiverLock(), h.DaemonLock()} {
			eventually(t, h, "Forge stopped", func() bool { held, err := service.Held(l); return err == nil && !held })
		}
		<-gone
		time.Sleep(200 * time.Millisecond) // en Windows, un .exe que acaba de salir sigue en uso un instante
	})
	waitVersion(t, h, first)
	id, err := h.EnsureID()
	must(t, err)
	attends := func() bool { return receiver.Probe(context.Background(), signals.Port, id) == nil }

	update := func(from, to string) {
		t.Helper()
		next := filepath.Join(t.TempDir(), "forge"+exeSuffix())
		nextSup := filepath.Join(filepath.Dir(next), service.SupervisorName)
		build(t, to, key, next, nextSup)
		bins := map[string][]byte{filepath.Base(next): readBytes(t, next)}
		if runtime.GOOS == "windows" {
			bins[service.SupervisorName] = readBytes(t, nextSup)
		}
		srv := newRelease(t, to, priv, map[string]map[string][]byte{runtime.GOOS + "/" + runtime.GOARCH: bins}).Serve(t)
		must(t, config.SaveServerURL(h.Config(), srv.URL))
		if out := forge("update"); !strings.Contains(out, from+" → "+to) || !strings.Contains(out, "El daemon ya corre con "+to) {
			t.Fatalf("output:\n%s", out)
		}
		waitVersion(t, h, to)
	}
	steps := []string{first, "0.8.0", "0.9.0"}
	if published {
		update(steps[0], steps[1])
		if runtime.GOOS != "windows" { // en Windows lo ha lanzado el propio supervisor antiguo
			forge("daemon", "--ensure")
		}
		eventually(t, h, "the guard", attends)
		steps = append(steps[1:], "0.10.0")
	}
	eventually(t, h, "the port attended", attends)

	stop := signals.Keep(t)
	for i := range steps[1:] {
		update(steps[i], steps[i+1])
		eventually(t, h, "the receiver updated", func() bool {
			return strings.Contains(string(readBytes(t, h.ReceiverInfo())), `"version":"`+steps[i+1]+`"`) && attends()
		})
	}
	stop()
	signals.Stored(t)
	if v := forge("version"); strings.TrimSpace(v) != "forge "+steps[2] {
		t.Fatalf("installed binary: %q", v)
	}
	if !published {
		select {
		case <-gone:
			t.Error("the guard is not the one it started with")
		default:
		}
	}
	// De los apartados solo queda aquel desde el que corre el guardián.
	CleanOld(exe)
	want := []string{filepath.Base(exe)}
	if runtime.GOOS == "windows" {
		want = append(want, service.SupervisorName, service.SupervisorName+"."+steps[0]+OldSuffix)
	}
	assertOnly(t, filepath.Dir(exe), want...)
}

func eventually(t *testing.T, h home.Home, what string, cond func() bool) {
	t.Helper()
	for end := time.Now().Add(45 * time.Second); !cond(); time.Sleep(50 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("timeout: %s\n%s", what, logsOf(t, h))
		}
	}
}

func logsOf(t *testing.T, h home.Home) string {
	t.Helper()
	files, _ := os.ReadDir(h.Logs())
	var b strings.Builder
	for _, f := range files {
		b.Write(readBytes(t, filepath.Join(h.Logs(), f.Name())))
	}
	return b.String()
}

func exeSuffix() string {
	if runtime.GOOS == "windows" {
		return ".exe"
	}
	return ""
}

func build(t *testing.T, version, key, exe, supervisor string) {
	t.Helper()
	buildFrom(t, ".", version, key, exe, supervisor)
}

// buildFrom compila el módulo que hay en src.
func buildFrom(t *testing.T, src, version, key, exe, supervisor string) {
	t.Helper()
	ld := "-X main.version=" + version + " -X github.com/hiberus-industria/forge/cli/internal/update.publicKeyB64=" + key
	run := func(out, pkg, extra string) {
		c := exec.Command("go", "build", "-ldflags", strings.TrimSpace(ld+" "+extra), "-o", out, pkg)
		c.Dir = src
		var stderr bytes.Buffer
		c.Stderr = &stderr
		if err := c.Run(); err != nil {
			t.Fatalf("go build %s: %v\n%s", pkg, err, stderr.String())
		}
	}
	run(exe, "github.com/hiberus-industria/forge/cli/cmd/forge", "")
	if runtime.GOOS == "windows" {
		run(supervisor, "github.com/hiberus-industria/forge/cli/cmd/forge-daemon", "-H=windowsgui")
	}
}

func waitVersion(t *testing.T, h home.Home, version string) control.DaemonInfo {
	t.Helper()
	deadline := time.Now().Add(30 * time.Second)
	for {
		info, ok, err := control.ReadDaemonInfo(h)
		running, _ := service.Held(h.DaemonLock())
		if err == nil && ok && running && info.Version == version {
			return info
		}
		if time.Now().After(deadline) {
			t.Fatalf("daemon not running with %s (info %+v, running %v)\nlogs:\n%s", version, info, running, logsOf(t, h))
		}
		time.Sleep(200 * time.Millisecond)
	}
}

func readBytes(t *testing.T, p string) []byte {
	t.Helper()
	b, err := os.ReadFile(p)
	must(t, err)
	return b
}
