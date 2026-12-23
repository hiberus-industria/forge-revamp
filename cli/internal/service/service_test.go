package service

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/home"
)

// fakeSys registra los comandos y los arranques en lugar de ejecutarlos.
type fakeSys struct {
	cmds    []string
	spawned []string
	// fail hace fallar los comandos que empiezan por este prefijo.
	fail string
	// failTimes, si no es 0, hace fallar solo las primeras veces.
	failTimes int
	systemd   bool
}

func (f *fakeSys) env(t *testing.T, p Platform) Env {
	t.Helper()
	dir := t.TempDir()
	forge := home.At(filepath.Join(dir, "forge"))
	if err := forge.Ensure(); err != nil {
		t.Fatal(err)
	}
	uh := filepath.Join(dir, "user home")
	if err := os.MkdirAll(uh, 0o755); err != nil {
		t.Fatal(err)
	}
	return Env{
		Platform: p, UserHome: uh, Forge: forge, Exe: filepath.Join(uh, ".local", "bin", "forge"), UID: 501,
		Getenv: func(string) string { return "" },
		Run: func(_ context.Context, name string, args ...string) error {
			c := strings.Join(append([]string{name}, args...), " ")
			f.cmds = append(f.cmds, c)
			if f.fail != "" && strings.HasPrefix(c, f.fail) {
				if f.failTimes == 0 {
					return errors.New("failed")
				}
				f.failTimes--
				if f.failTimes == 0 {
					f.fail = ""
				}
				return errors.New("failed")
			}
			if c == "systemctl --user show-environment" && !f.systemd {
				return errors.New("no systemd")
			}
			return nil
		},
		Spawn: func(exe string, args ...string) error {
			f.spawned = append(f.spawned, strings.Join(append([]string{filepath.Base(exe)}, args...), " "))
			return nil
		},
		SystemdBooted: func() bool { return f.systemd },
	}
}

func write(t *testing.T, p, s string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(s), 0o644); err != nil {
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

func TestLock(t *testing.T) {
	p := filepath.Join(t.TempDir(), "daemon.lock")
	l, err := TryLock(p)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := TryLock(p); !errors.Is(err, ErrLocked) {
		t.Fatalf("second lock: %v", err)
	}
	if held, err := Held(p); err != nil || !held {
		t.Fatalf("held = %v, %v", held, err)
	}
	if err := l.Unlock(); err != nil {
		t.Fatal(err)
	}
	if held, err := Held(p); err != nil || held {
		t.Fatalf("held after unlock = %v, %v", held, err)
	}
}

// TestLockIsReleasedWhenTheProcessIsKilled: matar el daemon suelta el lock y
// --ensure puede arrancar otro (sin ficheros huérfanos).
func TestLockIsReleasedWhenTheProcessIsKilled(t *testing.T) {
	if p := os.Getenv("FORGE_TEST_HOLD_LOCK"); p != "" {
		if _, err := TryLock(p); err != nil {
			os.Exit(2)
		}
		_ = os.WriteFile(p+".ready", nil, 0o644)
		time.Sleep(time.Minute)
		os.Exit(0)
	}
	p := filepath.Join(t.TempDir(), "daemon.lock")
	cmd := exec.Command(os.Args[0], "-test.run=^TestLockIsReleasedWhenTheProcessIsKilled$")
	cmd.Env = append(os.Environ(), "FORGE_TEST_HOLD_LOCK="+p)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(10 * time.Second)
	for !fileExists(p + ".ready") {
		if time.Now().After(deadline) {
			t.Fatal("helper did not take the lock")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if held, _ := Held(p); !held {
		t.Fatal("lock must be held by the helper")
	}
	if err := cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = cmd.Wait()
	if held, err := Held(p); err != nil || held {
		t.Fatalf("lock still held after kill: %v, %v", held, err)
	}
}

func TestEnsure(t *testing.T) {
	ctx := context.Background()

	t.Run("running daemon: nothing to do", func(t *testing.T) {
		f := &fakeSys{}
		e := f.env(t, Linux)
		l, err := TryLock(e.Forge.DaemonLock())
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = l.Unlock() }()
		if started, err := Ensure(ctx, e); err != nil || started || len(f.spawned)+len(f.cmds) != 0 {
			t.Fatalf("started=%v err=%v spawned=%v cmds=%v", started, err, f.spawned, f.cmds)
		}
	})
	t.Run("no service: detached daemon", func(t *testing.T) {
		f := &fakeSys{}
		if started, err := Ensure(ctx, f.env(t, WSL)); err != nil || !started || strings.Join(f.spawned, ";") != "forge daemon" {
			t.Fatalf("started=%v err=%v spawned=%v", started, err, f.spawned)
		}
	})
	t.Run("systemd unit: started by systemd", func(t *testing.T) {
		f := &fakeSys{}
		e := f.env(t, Linux)
		write(t, e.unitPath(), unit(e))
		if _, err := Ensure(ctx, e); err != nil || len(f.spawned) != 0 || f.cmds[0] != "systemctl --user start forge.service" {
			t.Fatalf("err=%v spawned=%v cmds=%v", err, f.spawned, f.cmds)
		}
	})
	t.Run("systemd fails: detached daemon", func(t *testing.T) {
		f := &fakeSys{fail: "systemctl"}
		e := f.env(t, WSL)
		write(t, e.unitPath(), unit(e))
		if _, err := Ensure(ctx, e); err != nil || strings.Join(f.spawned, ";") != "forge daemon" {
			t.Fatalf("err=%v spawned=%v", err, f.spawned)
		}
	})
	t.Run("LaunchAgent: kickstart", func(t *testing.T) {
		f := &fakeSys{}
		e := f.env(t, MacOS)
		write(t, e.plistPath(), plist(e))
		if _, err := Ensure(ctx, e); err != nil || len(f.spawned) != 0 || f.cmds[0] != "launchctl kickstart gui/501/com.hiberus.forge" {
			t.Fatalf("err=%v spawned=%v cmds=%v", err, f.spawned, f.cmds)
		}
	})
	t.Run("Windows: supervisor, or daemon if it is missing", func(t *testing.T) {
		f := &fakeSys{}
		e := f.env(t, Windows)
		if _, err := Ensure(ctx, e); err != nil || strings.Join(f.spawned, ";") != "forge daemon" {
			t.Fatalf("without supervisor: err=%v spawned=%v", err, f.spawned)
		}
		write(t, e.Supervisor(), "")
		f.spawned = nil
		if _, err := Ensure(ctx, e); err != nil || strings.Join(f.spawned, ";") != SupervisorName {
			t.Fatalf("with supervisor: err=%v spawned=%v", err, f.spawned)
		}
		// Supervisor vivo (el daemon puede estar en su espera): nada.
		l, err := TryLock(e.Forge.SupervisorLock())
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = l.Unlock() }()
		f.spawned = nil
		if started, err := Ensure(ctx, e); err != nil || started || len(f.spawned) != 0 {
			t.Fatalf("supervisor running: started=%v spawned=%v", started, f.spawned)
		}
	})
}

func TestSystemd(t *testing.T) {
	ctx := context.Background()
	f := &fakeSys{}
	e := f.env(t, Linux)
	e.Exe = "/home/ana/my bin/forge%1"
	if err := Install(ctx, e); err != nil {
		t.Fatal(err)
	}
	got := read(t, filepath.Join(e.UserHome, ".config", "systemd", "user", "forge.service"))
	for _, want := range []string{`ExecStart="/home/ana/my bin/forge%%1" daemon`, "Restart=on-failure", "WantedBy=default.target"} {
		if !strings.Contains(got, want) {
			t.Errorf("unit lacks %q:\n%s", want, got)
		}
	}
	want := "systemctl --user daemon-reload;systemctl --user enable forge.service;systemctl --user restart forge.service"
	if strings.Join(f.cmds, ";") != want {
		t.Fatalf("cmds = %v", f.cmds)
	}
	st, err := Check(ctx, e)
	if err != nil || !st.Installed || len(st.Problems) != 0 || st.Running {
		t.Fatalf("check = %+v, %v", st, err)
	}
	e.Exe = "/otro/forge"
	if st, _ := Check(ctx, e); len(st.Problems) != 1 {
		t.Fatalf("moved binary must be a problem: %+v", st)
	}
	if err := Uninstall(ctx, e); err != nil || fileExists(e.unitPath()) {
		t.Fatalf("uninstall: %v", err)
	}
	if st, _ := Check(ctx, e); st.Installed {
		t.Fatal("still installed")
	}
}

func TestLaunchd(t *testing.T) {
	ctx := context.Background()
	f := &fakeSys{}
	e := f.env(t, MacOS)
	e.Exe = "/Users/ana/.local/bin/forge&co"
	if err := Install(ctx, e); err != nil {
		t.Fatal(err)
	}
	got := read(t, filepath.Join(e.UserHome, "Library", "LaunchAgents", "com.hiberus.forge.plist"))
	for _, want := range []string{"<string>/Users/ana/.local/bin/forge&amp;co</string>", "<key>KeepAlive</key>\n\t<true/>", "<key>RunAtLoad</key>"} {
		if !strings.Contains(got, want) {
			t.Errorf("plist lacks %q:\n%s", want, got)
		}
	}
	want := "launchctl bootout gui/501/com.hiberus.forge;launchctl bootstrap gui/501 " + e.plistPath()
	if strings.Join(f.cmds, ";") != want {
		t.Fatalf("cmds = %v", f.cmds)
	}
	if st, err := Check(ctx, e); err != nil || !st.Installed || len(st.Problems) != 0 {
		t.Fatalf("check = %+v, %v", st, err)
	}
	if err := Uninstall(ctx, e); err != nil || fileExists(e.plistPath()) {
		t.Fatalf("uninstall: %v", err)
	}
}

func TestLaunchdBootstrapRetriesAfterBootout(t *testing.T) {
	ctx := context.Background()
	defer func(w time.Duration) { bootstrapWait = w }(bootstrapWait)
	bootstrapWait = time.Millisecond
	f := &fakeSys{fail: "launchctl bootstrap", failTimes: 2}
	e := f.env(t, MacOS)
	if err := Install(ctx, e); err != nil {
		t.Fatalf("install: %v (cmds %v)", err, f.cmds)
	}
	if len(f.cmds) != 4 {
		t.Fatalf("cmds = %v", f.cmds)
	}
	f.fail, f.failTimes = "launchctl bootstrap", 0
	if err := Install(ctx, e); err == nil {
		t.Fatal("a bootstrap that always fails must fail")
	}
}

func TestWSLOnDemand(t *testing.T) {
	ctx := context.Background()
	f := &fakeSys{}
	e := f.env(t, WSL)
	const bashrc = "# de la persona\nalias ll='ls -l'\n"
	const profile = "export PATH=\"$HOME/bin:$PATH\""
	write(t, filepath.Join(e.UserHome, ".bashrc"), bashrc)
	write(t, filepath.Join(e.UserHome, ".profile"), profile)

	if err := Install(ctx, e); err != nil {
		t.Fatal(err)
	}
	block := profileBlock(e)
	if got := read(t, filepath.Join(e.UserHome, ".bashrc")); got != bashrc+block {
		t.Fatalf(".bashrc =\n%s", got)
	}
	if got := read(t, filepath.Join(e.UserHome, ".profile")); got != profile+"\n"+block {
		t.Fatalf(".profile =\n%s", got)
	}
	if fileExists(filepath.Join(e.UserHome, ".zshrc")) {
		t.Fatal(".zshrc must not be created")
	}
	if !strings.Contains(block, `'`+e.Exe+`' daemon --ensure`) {
		t.Fatalf("block must use the absolute binary:\n%s", block)
	}
	// Sin systemd: arranca ya el daemon desacoplado.
	if strings.Join(f.spawned, ";") != "forge daemon" || fileExists(e.unitPath()) {
		t.Fatalf("spawned=%v", f.spawned)
	}
	if st, err := Check(ctx, e); err != nil || !st.Installed || len(st.Problems) != 0 {
		t.Fatalf("check = %+v, %v", st, err)
	}
	// Idempotente.
	if err := Install(ctx, e); err != nil {
		t.Fatal(err)
	}
	if got := read(t, filepath.Join(e.UserHome, ".bashrc")); got != bashrc+block {
		t.Fatalf("second install changed .bashrc:\n%s", got)
	}
	if err := Uninstall(ctx, e); err != nil {
		t.Fatal(err)
	}
	if got := read(t, filepath.Join(e.UserHome, ".bashrc")); got != bashrc {
		t.Fatalf(".bashrc after uninstall =\n%s", got)
	}
	if got := read(t, filepath.Join(e.UserHome, ".profile")); got != profile+"\n" {
		t.Fatalf(".profile after uninstall = %q", got)
	}
	if st, err := Check(ctx, e); err != nil || st.Installed || len(st.Problems) != 0 {
		t.Fatalf("after uninstall: %+v, %v", st, err)
	}
	// Bloque quitado a mano de un fichero: es un fallo.
	if err := Install(ctx, e); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(e.UserHome, ".bashrc"), bashrc)
	if st, _ := Check(ctx, e); !st.Installed || len(st.Problems) != 1 {
		t.Fatalf("missing block in .bashrc: %+v", st)
	}
}

func TestWSLWithSystemd(t *testing.T) {
	ctx := context.Background()
	f := &fakeSys{systemd: true}
	e := f.env(t, WSL)
	if err := Install(ctx, e); err != nil {
		t.Fatal(err)
	}
	// Sin ficheros de arranque: se crea .profile.
	if !strings.Contains(read(t, filepath.Join(e.UserHome, ".profile")), "daemon --ensure") {
		t.Fatal("missing .profile block")
	}
	if !fileExists(e.unitPath()) || len(f.spawned) != 0 {
		t.Fatalf("want systemd unit and no detached daemon; spawned=%v", f.spawned)
	}
	st, err := Check(ctx, e)
	if err != nil || !st.Installed || len(st.Problems) != 0 || !strings.Contains(st.Mechanism, "systemd") {
		t.Fatalf("check = %+v, %v", st, err)
	}
	if err := Uninstall(ctx, e); err != nil || fileExists(e.unitPath()) {
		t.Fatalf("uninstall: %v", err)
	}
}

// Un proceso de fondo no hereda el servidor del comando que lo arranca (D217).
func TestDaemonEnvDropsTheServer(t *testing.T) {
	got := daemonEnv([]string{"HOME=/h", "FORGE_SERVER_URL=https://otro", "FORGE_HOME=/f", "forge_server_url=x", "FORGE_SERVER_URL_X=1"})
	if want := []string{"HOME=/h", "FORGE_HOME=/f", "FORGE_SERVER_URL_X=1"}; !slices.Equal(got, want) {
		t.Fatalf("env = %q", got)
	}
}
