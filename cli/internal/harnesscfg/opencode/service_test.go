package opencode

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"
)

// fakeEnv convierte el binario de los tests en un opencode que contesta lo que lleva.
const (
	fakeEnv = "FORGE_FAKE_OPENCODE"
	argsEnv = "FORGE_FAKE_OPENCODE_ARGS"
	// La dirección y la contraseña de su servicio.
	fakeURL, fakePassword = "http://127.0.0.1:49374", "CENTINELA-CLAVE"
)

func TestMain(m *testing.M) {
	mode := os.Getenv(fakeEnv)
	if mode == "" {
		os.Exit(m.Run())
	}
	args := strings.Join(os.Args[1:], " ")
	if f, err := os.OpenFile(os.Getenv(argsEnv), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600); err == nil {
		_, _ = fmt.Fprintln(f, args)
		_ = f.Close()
	}
	if operation, ok := strings.CutPrefix(args, "api "); ok {
		// Sin --server, el de verdad arranca el servicio parado y reinicia el que no contesta.
		if !strings.Contains(args, " --server "+fakeURL) || os.Getenv("OPENCODE_PASSWORD") != fakePassword {
			fmt.Fprintln(os.Stderr, "no server or no password")
			os.Exit(3)
		}
		args = "api " + strings.Replace(operation, " --server "+fakeURL, "", 1)
	}
	switch {
	case mode == "hang":
		time.Sleep(time.Minute)
	case args == "service status" && mode == "stopped":
		fmt.Println("stopped")
	case args == "service status":
		fmt.Println(fakeURL)
	case args == "service get password":
		fmt.Println(fakePassword)
	case args == "api session.active":
		fmt.Println(`{"data":{"ses_a":{"type":"running"}}}`)
	case args == "api session.get --param sessionID=ses_gone":
		fmt.Println(`{"_tag":"SessionNotFoundError","sessionID":"ses_gone","message":"Session not found: ses_gone"}`)
		fmt.Fprintln(os.Stderr, "HTTP 404 Not Found")
		os.Exit(1)
	case args == "api session.get --param sessionID=ses_default": // no se eligió modelo
		fmt.Println(`{"data":{"id":"ses_default","cost":0,"tokens":{"input":1,"output":0,"reasoning":0,"cache":{"read":0,"write":0}},"time":{"created":1798114005822},"location":{"directory":"/home/ana"}}}`)
	case args == "api session.get --param sessionID=ses_other":
		fmt.Println(`{"data":{"id":"ses_other","title":"TEXTO-CENTINELA"}}`)
	case args == "api session.get --param sessionID=ses_html":
		fmt.Println(`TEXTO-CENTINELA`)
	case args == "api session.get --param sessionID=ses_error":
		fmt.Println(`{"_tag":"UnknownError","message":"TEXTO-CENTINELA"}`)
		fmt.Fprintln(os.Stderr, "TEXTO-CENTINELA")
		os.Exit(1)
	default: // la forma de una respuesta de la 2.5.0
		fmt.Println(`{"data":{"id":"ses_a","parentID":"ses_p","projectID":"0e56","agent":"general","model":{"id":"m","providerID":"mock","variant":"high"},"cost":0.0010868,` +
			`"tokens":{"input":512,"output":143,"reasoning":5,"cache":{"read":438,"write":188}},"outcome":"succeeded",` +
			`"time":{"created":1798114005822,"updated":1798114008304,"busy":1798114008083,"idle":1798114008316},"title":"TEXTO-CENTINELA","location":{"directory":"/home/ana/proyecto"}}}`)
	}
	os.Exit(0)
}

// install pone el binario falso en dir y deja un PATH como el de launchd. Devuelve dónde
// apunta con qué argumentos lo llaman.
func install(t *testing.T, dir, mode string) string {
	t.Helper()
	name := "opencode"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	exe, err := os.Executable()
	must(t, err)
	src, err := os.Open(exe)
	must(t, err)
	defer func() { _ = src.Close() }()
	must(t, os.MkdirAll(dir, 0o755))
	dst, err := os.OpenFile(filepath.Join(dir, name), os.O_CREATE|os.O_WRONLY, 0o755)
	must(t, err)
	_, err = io.Copy(dst, src)
	must(t, errors.Join(err, dst.Close()))
	args := filepath.Join(t.TempDir(), "args")
	t.Setenv(fakeEnv, mode)
	t.Setenv(argsEnv, args)
	return args
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// cleanHome es un equipo sin nada en el PATH.
func cleanHome(t *testing.T) string {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("PATH", t.TempDir())
	return home
}

// El daemon arranca con un PATH mínimo: el binario se busca también donde lo dejan sus
// instaladores.
func TestFind(t *testing.T) {
	home := cleanHome(t)
	if p, ok := Find(); ok && strings.HasPrefix(p, home) {
		t.Fatalf("found %s", p)
	}
	dir := filepath.Join(home, ".opencode", "bin")
	install(t, dir, "x")
	if p, ok := Find(); !ok || filepath.Dir(p) != dir {
		t.Fatalf("Find = %s, %v", p, ok)
	}
	for _, d := range []struct{ os, dir string }{
		{"", ".local/bin"}, {"", ".bun/bin"}, {"", ".volta/bin"}, {"", ".npm-global/bin"}, {"", ".yarn/bin"},
		{"unix", ".nvm/versions/node/v22.22.0/bin"}, {"unix", ".local/share/fnm/node-versions/v22.22.0/installation/bin"},
		{"unix", ".fnm/node-versions/v22.22.0/installation/bin"},
		{"linux", ".local/share/pnpm"}, {"linux", ".local/share/pnpm/bin"},
		{"darwin", "Library/pnpm"}, {"darwin", "Library/pnpm/bin"}, {"darwin", "Library/Application Support/fnm/node-versions/v22.22.0/installation/bin"},
		{"windows", "AppData/Roaming/npm"}, {"windows", "scoop/shims"}, {"windows", "AppData/Local/mise/shims"}, {"windows", "AppData/Local/Volta/bin"},
		{"windows", "AppData/Local/pnpm"}, {"windows", "AppData/Local/pnpm/bin"}, {"windows", "AppData/Local/Yarn/bin"},
		{"windows", "AppData/Roaming/fnm/node-versions/v22.22.0/installation"}, {"windows", ".fnm/node-versions/v22.22.0/installation"},
	} {
		if d.os != "" && d.os != runtime.GOOS && (d.os != "unix" || runtime.GOOS == "windows") {
			continue
		}
		dir := filepath.Join(cleanHome(t), filepath.FromSlash(d.dir))
		install(t, dir, "x")
		if p, ok := Find(); !ok || filepath.Dir(p) != dir {
			t.Errorf("Find = %s, %v; it is in %s", p, ok, dir)
		}
	}
	// Con varias versiones de node, la última.
	node, bin := filepath.Join(cleanHome(t), ".fnm", "node-versions"), filepath.Join("installation", "bin")
	if runtime.GOOS == "windows" {
		bin = "installation"
	}
	for _, v := range []string{"v9.11.2", "v22.22.0", "v22.3.0"} {
		install(t, filepath.Join(node, v, bin), "x")
	}
	if p, ok := Find(); !ok || filepath.Dir(p) != filepath.Join(node, "v22.22.0", bin) {
		t.Errorf("Find = %s, %v; it is not the last one", p, ok)
	}
	first := t.TempDir()
	install(t, first, "x")
	t.Setenv("PATH", first)
	if p, ok := Find(); !ok || filepath.Dir(p) != first {
		t.Fatalf("Find = %s, %v; the one in PATH goes first", p, ok)
	}
}

func TestService(t *testing.T) {
	ctx, s := context.Background(), Service{Run: Exec}
	args := install(t, filepath.Join(cleanHome(t), ".opencode", "bin"), "running")
	c, on, err := s.Running(ctx)
	if want := (Conn{url: fakeURL, password: fakePassword}); err != nil || !on || c != want || strings.Contains(fmt.Sprintf("%v %+v", c, c), "CENTINELA") {
		t.Fatalf("Running = %v, %v, %v", c, on, err)
	}
	if active, err := s.Active(ctx, c); err != nil || !reflect.DeepEqual(active, map[string]bool{"ses_a": true}) {
		t.Errorf("Active = %v, %v", active, err)
	}
	got, err := s.Session(ctx, c, "ses_a")
	want := Session{
		Parent: "ses_p", Directory: "/home/ana/proyecto", Created: time.UnixMilli(1798114005822).UTC(), Busy: time.UnixMilli(1798114008083).UTC(),
		Idle: time.UnixMilli(1798114008316).UTC(), Provider: "mock", Model: "m", Variant: "high", Tokens: Tokens{Input: 512, Output: 143, Reasoning: 5}, Cost: 0.0010868,
	}
	want.Tokens.Cache.Read, want.Tokens.Cache.Write = 438, 188
	if err != nil || got != want {
		t.Errorf("Session = %+v, %v", got, err)
	}
	if got, err := s.Session(ctx, c, "ses_default"); err != nil || got.Model != "" || got.Provider != "" || got.Tokens.Input != 1 {
		t.Errorf("without choosing a model: %+v, %v", got, err)
	}
	if _, err := s.Session(ctx, c, "ses_gone"); !errors.Is(err, ErrNoSession) {
		t.Errorf("a deleted session: %v", err)
	}
	for _, id := range []string{"ses_other", "ses_html", "ses_error"} { // sin repetir lo que contesta
		if _, err := s.Session(ctx, c, id); err == nil || errors.Is(err, ErrNoSession) || strings.Contains(err.Error(), "CENTINELA") {
			t.Errorf("%s: %v", id, err)
		}
	}
	// Nada que pare, arranque o cambie el servicio de la persona, ni la contraseña a la vista.
	for _, l := range ran(t, args) {
		if l != "service status" && l != "service get password" && l != "api session.active --server "+fakeURL && !strings.HasPrefix(l, "api session.get --server "+fakeURL+" --param sessionID=ses_") {
			t.Errorf("ran opencode %s", l)
		}
	}
}

// ran son las órdenes que ha recibido el binario falso.
func ran(t *testing.T, args string) []string {
	t.Helper()
	raw, err := os.ReadFile(args)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	must(t, err)
	return strings.Split(strings.TrimSpace(string(raw)), "\n")
}

// El id llega en una señal, que puede enviar cualquier proceso del equipo: uno que no es
// de opencode no pasa a la línea de órdenes, que en Windows puede leer cmd.exe.
func TestSessionIDsAreNotTrusted(t *testing.T) {
	args := install(t, filepath.Join(cleanHome(t), ".opencode", "bin"), "running")
	for _, id := range []string{"", "ses_", "ses_x&calc.exe", `ses_x" & calc.exe`, "ses_x y", "ses_%PATH%", "ses_x\n", "x\nses_x", "--server=http://example.com"} {
		if _, err := (Service{Run: Exec}).Session(context.Background(), Conn{url: fakeURL, password: fakePassword}, id); !errors.Is(err, ErrNoSession) {
			t.Errorf("%q: %v", id, err)
		}
	}
	if got := ran(t, args); got != nil {
		t.Errorf("ran opencode %q", got)
	}
}

func TestServiceNotRunning(t *testing.T) {
	home := cleanHome(t)
	running := func() (bool, error) {
		_, on, err := Service{Run: Exec}.Running(context.Background())
		return on, err
	}
	if _, found := Find(); !found { // si el equipo tiene uno en una carpeta del sistema, no se toca
		if on, err := running(); !errors.Is(err, ErrNoBinary) || on || Installed() != nil {
			t.Errorf("without opencode: %v, %v", on, err)
		}
	}
	args := install(t, filepath.Join(home, ".opencode", "bin"), "stopped")
	if on, err := running(); err != nil || on || len(ran(t, args)) != 1 || Installed() == nil {
		t.Errorf("stopped: %v, %v", on, err)
	}
	t.Setenv(fakeEnv, "hang")
	callTimeout = 200 * time.Millisecond
	t.Cleanup(func() { callTimeout = 10 * time.Second })
	if _, err := running(); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("hung: %v", err)
	}
}
