package service

import (
	"context"
	"errors"
	"os"
	"runtime"
	"slices"
	"strings"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/control"
)

// Lo que pararía al daemon que está haciendo la actualización, o cerraría el puerto.
func suicidal(cmds []string) []string {
	return slices.DeleteFunc(slices.Clone(cmds), func(c string) bool {
		return !strings.HasSuffix(c, "restart "+unitName) && !strings.HasSuffix(c, "stop "+unitName) && !strings.HasSuffix(c, "bootout gui/501/"+launchdLabel)
	})
}

// El daemon de una versión anterior, relevado por el sistema: Sync instala el receptor y no
// se toca a sí mismo, aunque haya que cambiar su definición.
func TestSyncFromTheDaemonOfTheService(t *testing.T) {
	ctx := context.Background()
	for _, p := range []Platform{MacOS, Linux, WSL} {
		for _, edited := range []bool{false, true} {
			f := &fakeSys{systemd: true}
			e := f.env(t, p)
			path, want := e.unitPath(), unit(e)
			if p == MacOS {
				path, want = e.plistPath(), plist(e)
			}
			text := want
			if edited {
				text = "from an older version"
			}
			write(t, path, text)
			for range 2 {
				if err := Sync(ctx, e); err != nil {
					t.Fatalf("%s: %v\n%s", p, err, strings.Join(f.cmds, "\n"))
				}
			}
			if got := suicidal(f.cmds); len(got) != 0 {
				t.Errorf("%s: the daemon stops itself: %v", p, got)
			}
			if b, err := os.ReadFile(path); err != nil || string(b) != want {
				t.Errorf("%s: definition %q, %v", p, b, err)
			}
			if port, err := e.telemetryPort(); err != nil || f.open.Load() != int64(port) {
				t.Errorf("%s: port %d, open %d, %v", p, port, f.open.Load(), err)
			}
			reloads := len(slices.DeleteFunc(slices.Clone(f.cmds), func(c string) bool { return c != "systemctl --user daemon-reload" }))
			if p != MacOS && !edited && reloads != 1 { // la del receptor
				t.Errorf("%s: %d reloads without changes:\n%s", p, reloads, strings.Join(f.cmds, "\n"))
			}
			if len(f.spawned) != 0 {
				t.Errorf("%s: spawned %v", p, f.spawned)
			}
		}
	}
}

// En una distro con systemd se renueva también el bloque del shell que dejó el CLI anterior, y se
// habilita la unidad si alguien la deshabilitó.
func TestSyncRepairsWhatTheOldVersionLeft(t *testing.T) {
	ctx := context.Background()
	f := &fakeSys{systemd: true}
	e := f.env(t, WSL)
	bashrc := e.UserHome + "/.bashrc"
	write(t, bashrc, "export A=1\n"+strings.Replace(profileBlock(e), "lo arranca si no está en marcha", "WSL; se para solo tras 30 min sin uso", 1))
	if err := Sync(ctx, e); err != nil {
		t.Fatal(err)
	}
	if got := read(t, bashrc); got != "export A=1\n"+profileBlock(e) {
		t.Errorf("shell block:\n%s", got)
	}
	enable := "systemctl --user enable " + unitName
	if slices.Contains(f.cmds, enable) {
		t.Errorf("enabled again:\n%s", strings.Join(f.cmds, "\n"))
	}
	f.cmds, f.fail = nil, "systemctl --user is-enabled --quiet "+unitName
	if err := Sync(ctx, e); err != nil || !slices.Contains(f.cmds, enable) {
		t.Errorf("disabled: %v\n%s", err, strings.Join(f.cmds, "\n"))
	}
}

// Un guardián en marcha se queda aunque la distro tenga ya systemd: cambiarlo pararía también a
// este daemon.
func TestSyncKeepsTheGuard(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("WSL only")
	}
	ctx := context.Background()
	f := &fakeSys{}
	e := f.env(t, WSL)
	f.guard(t, &e)
	if err := Sync(ctx, e); !errors.Is(err, ErrRelay) {
		t.Fatalf("Sync = %v", err)
	}
	f.systemd, f.cmds = true, nil
	if err := Sync(ctx, e); err != nil {
		t.Fatalf("with systemd: %v", err)
	}
	if guarded, err := GuardRunning(e); err != nil || !guarded || fileExists(e.unitPath()) || len(f.spawned) != 1 {
		t.Errorf("guard %v, %v; unit %v, spawned %v:\n%s", guarded, err, fileExists(e.unitPath()), f.spawned, strings.Join(f.cmds, "\n"))
	}
}

// Un daemon suelto (se inició sesión y nunca se instaló el servicio) deja su sitio al que
// arranca el sistema.
func TestSyncLeavesThePlaceToTheService(t *testing.T) {
	for p, loaded := range map[Platform]string{MacOS: "launchctl print", Linux: "systemctl --user is-active", WSL: "systemctl --user is-active"} {
		f := &fakeSys{systemd: true, fail: loaded}
		e := f.env(t, p)
		if err := Sync(context.Background(), e); !errors.Is(err, ErrRelay) {
			t.Fatalf("%s: %v", p, err)
		}
		start := map[bool]string{true: "launchctl bootstrap gui/501 " + e.plistPath(), false: "systemctl --user start " + unitName}[p == MacOS]
		if !slices.Contains(f.cmds, start) || len(suicidal(f.cmds)) != 0 {
			t.Errorf("%s:\n%s", p, strings.Join(f.cmds, "\n"))
		}
	}
}

// Con el puerto ocupado se dice, y el daemon queda al día igual.
func TestSyncWithoutThePort(t *testing.T) {
	f := &fakeSys{systemd: true, busy: map[int]bool{47318: true}}
	e := f.env(t, Linux)
	err := Sync(context.Background(), e)
	if !errors.Is(err, ErrPortBusy) || !errors.As(err, new(*ReceiverError)) || !fileExists(e.unitPath()) {
		t.Errorf("Sync = %v, unit %v", err, fileExists(e.unitPath()))
	}
	// Sin systemd no hay quien lo guarde: nada que instalar.
	f = &fakeSys{}
	e = f.env(t, Linux)
	if err := Sync(context.Background(), e); !errors.Is(err, ErrNoSystemd) || fileExists(e.unitPath()) {
		t.Errorf("without systemd: Sync = %v, unit %v", err, fileExists(e.unitPath()))
	}
}

// En WSL sin systemd el daemon de antes lanza el guardián y sale; el que lanza este ya
// encuentra el puerto.
func TestSyncStartsTheGuardAndLeaves(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("WSL only")
	}
	ctx := context.Background()
	f := &fakeSys{}
	e := f.env(t, WSL)
	f.guard(t, &e)
	write(t, e.UserHome+"/.bashrc", "export A=1\n"+strings.Replace(profileBlock(e), "lo arranca si no está en marcha", "WSL; se para solo tras 30 min sin uso", 1))
	hold(t, e.Forge.DaemonLock(), func() {}, control.NewWatcher(e.Forge)) // este mismo
	if err := Sync(ctx, e); !errors.Is(err, ErrRelay) || !slices.Equal(f.spawned, []string{"forge guard"}) {
		t.Fatalf("Sync = %v, spawned %v", err, f.spawned)
	}
	if err := Sync(ctx, e); err != nil || len(f.spawned) != 1 {
		t.Fatalf("under the guard: Sync = %v, spawned %v", err, f.spawned)
	}
	if st, err := Check(ctx, e); err != nil || len(st.Problems) != 0 || !st.Installed {
		t.Errorf("the shell block of the older version is left: %+v, %v", st, err)
	}
}

// Si el guardián no arranca, el daemon no se va: no quedaría ninguno.
func TestSyncStaysWithoutAGuard(t *testing.T) {
	was := guardStart
	guardStart = 0
	t.Cleanup(func() { guardStart = was })
	f := &fakeSys{}
	if err := Sync(context.Background(), f.env(t, WSL)); err == nil || errors.Is(err, ErrRelay) {
		t.Errorf("Sync = %v", err)
	}
}
