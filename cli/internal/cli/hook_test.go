package cli

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/home"
)

// runHookCmd ejecuta forge hook y comprueba lo que la herramienta no puede notar nunca:
// un error o algo escrito.
func runHookCmd(t *testing.T, ensure func(context.Context), in io.Reader, args ...string) {
	t.Helper()
	var out bytes.Buffer
	cmd := newHookCmd(ensure)
	cmd.SetArgs(append([]string{}, args...))
	cmd.SetIn(in)
	cmd.SetOut(&out)
	cmd.SetErr(&out)
	if err := cmd.Execute(); err != nil || out.Len() > 0 {
		t.Errorf("%q: %v, %q", args, err, out.String())
	}
}

// hookPort deja un centro temporal cuyo puerto de telemetría es port.
func hookPort(t *testing.T, port int) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv(home.DevEnv, dir)
	must(t, os.WriteFile(filepath.Join(dir, "config.toml"), fmt.Appendf(nil, "[telemetry]\nport = %d\n", port), 0o600))
}

func listenTCP(t *testing.T, addr string) (net.Listener, int) {
	t.Helper()
	l, err := net.Listen("tcp4", addr)
	must(t, err)
	t.Cleanup(func() { _ = l.Close() })
	return l, l.Addr().(*net.TCPAddr).Port
}

const hookInput = `{"session_id":"s","cwd":"/a"}`

func TestHookNeverBothersTheTool(t *testing.T) {
	if hookLimit > 1800*time.Millisecond { // con lo que tarda en arrancar, menos de 2 s
		t.Errorf("hookLimit = %s", hookLimit)
	}
	ensured := make(chan struct{}, 20)
	stuck := func(ctx context.Context) {
		ensured <- struct{}{}
		if end, ok := ctx.Deadline(); !ok || time.Until(end) > hookLimit {
			t.Errorf("deadline %s, %v", time.Until(end), ok)
		}
		<-ctx.Done() // un servicio que no acaba de arrancar
	}
	nothing := func(context.Context) {}

	// Alguien acepta la conexión y no contesta: el sistema tiene el puerto y el receptor
	// no arranca.
	_, silent := listenTCP(t, "127.0.0.1:0")
	hookPort(t, silent)
	runHookCmd(t, stuck, strings.NewReader(hookInput), "SessionStart")
	if len(ensured) != 1 {
		t.Fatalf("ensured %d times", len(ensured))
	}

	l, closed := listenTCP(t, "127.0.0.1:0")
	must(t, l.Close())
	hookPort(t, closed)
	runHookCmd(t, nothing, strings.NewReader(hookInput), "SessionStart")
	// La herramienta no cierra la entrada.
	r, w := io.Pipe()
	defer func() { _ = w.Close() }()
	runHookCmd(t, nothing, r, "SessionStart")
	// Nada de esto es un error que contarle.
	for _, args := range [][]string{{}, {"UserPromptSubmit"}, {"--help"}, {"--flag=x", "y"}, {"a", "b"}} {
		runHookCmd(t, nothing, strings.NewReader("SECRETO"), args...)
	}
	runHookCmd(t, nothing, strings.NewReader("no es JSON"), "SessionStart")
	must(t, os.WriteFile(filepath.Join(os.Getenv(home.DevEnv), "config.toml"), []byte("rota ["), 0o600))
	runHookCmd(t, nothing, strings.NewReader(hookInput), "SessionStart")
}

// El receptor se está relevando, o lo acaba de arrancar el propio hook: el aviso llega.
func TestHookWaitsForTheReceiver(t *testing.T) {
	l, port := listenTCP(t, "127.0.0.1:0")
	must(t, l.Close())
	hookPort(t, port)
	got := make(chan string, 1)
	start := func(context.Context) {
		time.Sleep(300 * time.Millisecond)
		l, err := net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", port))
		if err != nil {
			t.Error(err)
			return
		}
		srv := &http.Server{Handler: http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
			b, _ := io.ReadAll(r.Body)
			got <- string(b)
		})}
		t.Cleanup(func() { _ = srv.Close() })
		go func() { _ = srv.Serve(l) }()
	}
	runHookCmd(t, start, strings.NewReader(hookInput), "CwdChanged")
	select {
	case b := <-got:
		if !strings.HasPrefix(b, `{"hook":"CwdChanged","session":"s","cwd":"/a","at":"`) {
			t.Fatalf("got %s", b)
		}
	default:
		t.Fatal("the notice was lost")
	}
}

// El comando no acaba antes que el arranque: si el proceso saliera a mitad, Forge podría
// quedarse sin arrancar.
func TestHookWaitsForForgeToStart(t *testing.T) {
	received := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { close(received) }))
	t.Cleanup(srv.Close)
	hookPort(t, srv.Listener.Addr().(*net.TCPAddr).Port)
	var started atomic.Bool
	runHookCmd(t, func(ctx context.Context) {
		select {
		case <-received:
		case <-ctx.Done():
			return
		}
		time.Sleep(100 * time.Millisecond) // el aviso ya está entregado, y esto sigue
		started.Store(true)
	}, strings.NewReader(hookInput), "SessionStart")
	if !started.Load() {
		t.Error("it did not wait")
	}
}

// El comando real arranca Forge si no está en marcha: en WSL sin systemd, nadie más lo
// hace. Con un HOME temporal y un systemctl que solo apunta lo que le piden.
func TestHookStartsForge(t *testing.T) {
	if _, err := os.Stat("/run/systemd/system"); err != nil {
		t.Skip("needs systemd")
	}
	dir, bin := t.TempDir(), t.TempDir()
	exe := filepath.Join(bin, "forge")
	if out, err := exec.Command("go", "build", "-o", exe, "../../cmd/forge").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	t.Cleanup(srv.Close)
	h, units, asked := home.At(filepath.Join(dir, home.DirName)), filepath.Join(dir, ".config", "systemd", "user"), filepath.Join(dir, "asked")
	must(t, os.MkdirAll(h.State(), 0o700))
	must(t, os.MkdirAll(units, 0o700))
	must(t, os.WriteFile(h.Credentials(), nil, 0o600)) // hay sesión iniciada
	must(t, os.WriteFile(h.Config(), fmt.Appendf(nil, "[telemetry]\nport = %d\n", srv.Listener.Addr().(*net.TCPAddr).Port), 0o600))
	must(t, os.WriteFile(filepath.Join(units, "forge.service"), nil, 0o600))
	must(t, os.WriteFile(filepath.Join(bin, "systemctl"), fmt.Appendf(nil, "#!/bin/sh\necho \"$@\" >> '%s'\n", asked), 0o700))

	cmd := exec.Command(exe, "hook", "SessionStart")
	cmd.Env = []string{"HOME=" + dir, "PATH=" + bin + ":/usr/bin:/bin"}
	cmd.Stdin = strings.NewReader(hookInput)
	if out, err := cmd.CombinedOutput(); err != nil || len(out) > 0 {
		t.Fatalf("%v: %s", err, out)
	}
	got, err := os.ReadFile(asked)
	if err != nil || !strings.Contains(string(got), "--user start forge") {
		t.Fatalf("asked %q, %v", got, err)
	}
}

// El comando raíz no espera a su propio --ensure antes del hook: el plazo es uno.
func TestHookIsBuiltIn(t *testing.T) {
	cmd, _, err := NewRoot("test").Find([]string{"hook", "SessionStart"})
	if err != nil || cmd.Name() != "hook" || !cmd.Hidden || cmd.Annotations[noEnsure] == "" {
		t.Fatalf("%+v, %v", cmd, err)
	}
}

// Los traductores, solo en desarrollo; en un equipo instalado siguen los recolectores.
func TestTranslatorsRunOnlyInDevelopment(t *testing.T) {
	l := local{home: home.At(t.TempDir())}
	t.Setenv(home.DevEnv, "")
	if l.translators(nil, nil) != nil {
		t.Error("translators on an installed machine")
	}
	if _, err := resyncKind("codex"); err == nil {
		t.Error("no collector reads codex")
	}
	if k, err := resyncKind("opencode"); err != nil || k != "opencode" {
		t.Errorf("resyncKind = %q, %v", k, err)
	}
	t.Setenv(home.DevEnv, t.TempDir())
	if l.translators(nil, nil) == nil {
		t.Error("no translators with FORGE_HOME")
	}
	if k, err := resyncKind("codex"); err != nil || k != "codex" {
		t.Errorf("resyncKind = %q, %v", k, err)
	}
	if _, err := resyncKind("opencode"); err == nil {
		t.Error("nobody translates opencode yet")
	}
}
