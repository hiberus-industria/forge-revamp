package update

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/config"
	"github.com/hiberus-industria/forge/cli/internal/control"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/service"
)

// Aceptación de P1.6b: con el daemon corriendo, forge update contra un
// servidor de descargas falso termina sin errores y el daemon queda en la
// versión nueva. Compila binarios reales (v0.1.0 instalado, v0.2.0
// publicado) con una clave de prueba. En Windows arranca el supervisor, como
// la clave Run; no se ejecuta desde WSL (el antivirus bloquea los .exe de
// \\wsl.localhost): se lanza a mano en PowerShell con
// go test -run TestUpdateEndToEnd ./internal/update/.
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

	// El daemon (o el supervisor en Windows) en marcha con 0.1.0.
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

func exeSuffix() string {
	if runtime.GOOS == "windows" {
		return ".exe"
	}
	return ""
}

func build(t *testing.T, version, key, exe, supervisor string) {
	t.Helper()
	ld := "-X main.version=" + version + " -X github.com/hiberus-industria/forge/cli/internal/update.publicKeyB64=" + key
	run := func(out, pkg, extra string) {
		c := exec.Command("go", "build", "-ldflags", strings.TrimSpace(ld+" "+extra), "-o", out, pkg)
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
			logs, _ := os.ReadDir(h.Logs())
			var b strings.Builder
			for _, l := range logs {
				b.Write(readBytes(t, filepath.Join(h.Logs(), l.Name())))
			}
			t.Fatalf("daemon not running with %s (info %+v, running %v)\nlogs:\n%s", version, info, running, b.String())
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
