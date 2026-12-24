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

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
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

// install pone el binario falso en dir. Devuelve dónde apunta con qué argumentos lo llaman.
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

// cleanMachine es un equipo sin nada en el PATH.
func cleanMachine(t *testing.T) harnesscfg.Env {
	home, path := t.TempDir(), t.TempDir()
	return harnesscfg.Env{UserHome: home, GOOS: runtime.GOOS, Root: t.TempDir(), Getenv: func(k string) string { return map[string]string{"PATH": path}[k] }}
}

// Vale el que guardó forge setup, si sigue ahí; si no, donde lo encuentre Env.
func TestFind(t *testing.T) {
	e := cleanMachine(t)
	if p, ok := Find(e, ""); ok {
		t.Fatalf("found %s", p)
	}
	own, saved := filepath.Join(e.UserHome, ".opencode", "bin"), filepath.Join(t.TempDir(), "my prefix")
	install(t, own, "x")
	install(t, saved, "x")
	found := filepath.Join(saved, filepath.Base(program(t, own)))
	if p, ok := Find(e, found); !ok || p != found {
		t.Fatalf("Find = %s, %v; forge setup saved %s", p, ok, found)
	}
	for _, gone := range []string{"", filepath.Join(t.TempDir(), "opencode"), "opencode"} {
		if p, ok := Find(e, gone); !ok || filepath.Dir(p) != own {
			t.Errorf("saved %q: Find = %s, %v", gone, p, ok)
		}
	}
}

// program es el binario que hay en una carpeta.
func program(t *testing.T, dir string) string {
	t.Helper()
	files, err := os.ReadDir(dir)
	must(t, err)
	return filepath.Join(dir, files[0].Name())
}

func TestService(t *testing.T) {
	e := cleanMachine(t)
	ctx, s := context.Background(), Service{Run: Exec(e, "")}
	args := install(t, filepath.Join(e.UserHome, ".opencode", "bin"), "running")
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
	e := cleanMachine(t)
	args := install(t, filepath.Join(e.UserHome, ".opencode", "bin"), "running")
	for _, id := range []string{"", "ses_", "ses_x&calc.exe", `ses_x" & calc.exe`, "ses_x y", "ses_%PATH%", "ses_x\n", "x\nses_x", "--server=http://example.com"} {
		if _, err := (Service{Run: Exec(e, "")}).Session(context.Background(), Conn{url: fakeURL, password: fakePassword}, id); !errors.Is(err, ErrNoSession) {
			t.Errorf("%q: %v", id, err)
		}
	}
	if got := ran(t, args); got != nil {
		t.Errorf("ran opencode %q", got)
	}
}

func TestServiceNotRunning(t *testing.T) {
	e := cleanMachine(t)
	run := Exec(e, "") // el mismo antes y después de instalarlo: el daemon ya está en marcha
	running := func() (bool, error) {
		_, on, err := Service{Run: run}.Running(context.Background())
		return on, err
	}
	if on, err := running(); !errors.Is(err, ErrNoBinary) || on || Installed(e, "") != nil {
		t.Errorf("without opencode: %v, %v", on, err)
	}
	args := install(t, filepath.Join(e.UserHome, ".opencode", "bin"), "stopped")
	if on, err := running(); err != nil || on || len(ran(t, args)) != 1 || Installed(e, "") == nil {
		t.Errorf("stopped: %v, %v", on, err)
	}
	t.Setenv(fakeEnv, "hang")
	callTimeout = 200 * time.Millisecond
	t.Cleanup(func() { callTimeout = 10 * time.Second })
	if _, err := running(); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("hung: %v", err)
	}
}
