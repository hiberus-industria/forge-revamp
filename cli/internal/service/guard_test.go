package service

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/config"
	"github.com/hiberus-industria/forge/cli/internal/control"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/receiver"
)

// guard hace que Spawn arranque un guardián de mentira: retiene su lock y abre el
// puerto de config.toml, y con la señal de parada lo suelta todo.
func (f *fakeSys) guard(t *testing.T, e *Env) {
	t.Helper()
	spawn, env := e.Spawn, *e
	e.Spawn = func(exe string, args ...string) error {
		if err := spawn(exe, args...); err != nil {
			return err
		}
		hold(t, env.Forge.SupervisorLock(), func() { f.open.Store(0) }, control.NewWatcher(env.Forge))
		port, err := env.telemetryPort()
		f.open.Store(int64(port))
		return err
	}
}

// hold retiene un lock hasta la señal de parada o el final de la prueba.
func hold(t *testing.T, path string, released func(), signals *control.Watcher) {
	t.Helper()
	l, err := TryLock(path)
	if err != nil {
		t.Fatal(err)
	}
	end, done := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		for {
			if k, ok := signals.Wait(end, 10*time.Millisecond); !ok || k == control.Stop {
				break
			}
		}
		released()
		_ = l.Unlock()
	}()
	t.Cleanup(func() { close(end); <-done })
}

// Con guardián se mira solo si está él: sin él, el puerto está cerrado aunque el
// daemon siga vivo.
func TestEnsureStartsTheGuard(t *testing.T) {
	for p, want := range map[Platform]string{Windows: SupervisorName, WSL: "forge guard"} {
		for _, tc := range []struct{ daemon, guard bool }{{false, false}, {true, false}, {false, true}, {true, true}} {
			f := &fakeSys{}
			e := f.env(t, p)
			write(t, e.Supervisor(), "")
			signals := control.NewWatcher(e.Forge)
			if tc.daemon {
				hold(t, e.Forge.DaemonLock(), func() {}, signals)
			}
			if tc.guard {
				hold(t, e.Forge.SupervisorLock(), func() {}, signals)
				want = ""
			}
			started, err := Ensure(context.Background(), e)
			if got := strings.Join(f.spawned, ";"); err != nil || got != want || started == tc.guard || len(f.cmds) != 0 {
				t.Errorf("%s %+v: spawned %q, started %v, %v, cmds %v", p, tc, got, started, err, f.cmds)
			}
		}
	}
}

// En WSL, quien tiene el puerto depende de si la distro arrancó con systemd y Forge se
// instaló con él.
func TestWSLGuardOnlyWithoutTheSystemdService(t *testing.T) {
	for _, tc := range []struct {
		booted, unit bool
		want         bool
	}{{false, false, true}, {false, true, true}, {true, false, true}, {true, true, false}} {
		f := &fakeSys{systemd: tc.booted}
		e := f.env(t, WSL)
		if tc.unit {
			write(t, e.unitPath(), unit(e))
		}
		if got := e.usesGuard(); got != tc.want {
			t.Errorf("%+v: %v", tc, got)
		}
		if e.LacksSystemd() == tc.booted {
			t.Errorf("%+v: lacks systemd = %v", tc, e.LacksSystemd())
		}
	}
	if e := (&fakeSys{}).env(t, Linux); e.usesGuard() || e.LacksSystemd() {
		t.Error("no guard outside WSL")
	}
}

func TestInstallWithTheGuard(t *testing.T) {
	ctx := context.Background()
	f := &fakeSys{busy: map[int]bool{47319: true}} // el de otra distro
	e := f.env(t, WSL)
	f.guard(t, &e)
	for range 2 { // la segunda no toca nada: el puerto es suyo
		if err := Install(ctx, e); err != nil {
			t.Fatal(err)
		}
		if cfg, err := config.Load(e.Forge.Config()); err != nil || cfg.Telemetry.Port != 47320 || !slices.Equal(f.spawned, []string{"forge guard"}) {
			t.Fatalf("port %d, %v, spawned %v", cfg.Telemetry.Port, err, f.spawned)
		}
	}
	st, err := CheckReceiver(ctx, e)
	if err != nil || !st.Installed || st.Port != 47320 || st.Err != nil {
		t.Fatalf("receiver = %+v, %v", st, err)
	}

	// Sin config.toml se queda con el puerto que ya atiende.
	f.busy = nil
	write(t, e.Forge.Config(), "")
	if err := Install(ctx, e); err != nil {
		t.Fatal(err)
	}
	if cfg, err := config.Load(e.Forge.Config()); err != nil || cfg.Telemetry.Port != 47320 {
		t.Fatalf("port = %d, %v", cfg.Telemetry.Port, err)
	}
}

// El guardián no consigue el puerto: el daemon queda instalado y se dice.
func TestInstallWithTheGuardSaysWhyItCannotReceive(t *testing.T) {
	fastReceiverWait(t)
	f := &fakeSys{}
	e := f.env(t, WSL)
	e.Probe = func(context.Context, int, string) error { return receiver.ErrTaken }
	err := Install(context.Background(), e)
	if !errors.As(err, new(*ReceiverError)) || !errors.Is(err, ErrPortBusy) || !slices.Equal(f.spawned, []string{"forge guard"}) {
		t.Fatalf("%v, spawned %v", err, f.spawned)
	}
}

// Con systemd recién activado, el guardián suelta el puerto antes de instalar.
func TestInstallMovesFromTheGuardToSystemd(t *testing.T) {
	ctx := context.Background()
	f := &fakeSys{systemd: true}
	e := f.env(t, WSL)
	f.guard(t, &e)
	if _, err := Ensure(ctx, e); err != nil || f.open.Load() != 47319 {
		t.Fatalf("%v, port %d", err, f.open.Load())
	}
	if err := Install(ctx, e); err != nil {
		t.Fatal(err)
	}
	if guarded, err := GuardRunning(e); err != nil || guarded || f.open.Load() != 47319 || !fileExists(e.userUnit("forge-receiver.socket")) {
		t.Fatalf("guard %v, %v, port %d", guarded, err, f.open.Load())
	}
	// Y ya no vuelve.
	f.spawned = nil
	if _, err := Ensure(ctx, e); err != nil || len(f.spawned) != 0 {
		t.Fatalf("%v, spawned %v", err, f.spawned)
	}
}

// Mientras se instala el servicio, un terminal que se abre o la statusline no traen de
// vuelta el guardián: querría el puerto y el bloqueo del receptor de systemd.
func TestNoCommandStartsAGuardWhileInstalling(t *testing.T) {
	ctx := context.Background()
	for _, before := range []bool{false, true} {
		f := &fakeSys{systemd: true}
		e := f.env(t, WSL)
		f.guard(t, &e)
		if before {
			if _, err := Ensure(ctx, e); err != nil {
				t.Fatal(err)
			}
		}
		f.spawned = nil
		run, asked := e.Run, 0
		e.Run = func(ctx context.Context, name string, args ...string) error {
			err := run(ctx, name, args...)
			if f.open.Load() != 0 && !fileExists(e.unitPath()) || slices.Contains(args, "forge-receiver.socket") {
				asked++
				if _, err := Ensure(ctx, e); err != nil {
					t.Error(err)
				}
			}
			return err
		}
		if err := Install(ctx, e); err != nil {
			t.Fatal(err)
		}
		if guarded, err := GuardRunning(e); err != nil || guarded || asked == 0 || len(f.spawned) != 0 {
			t.Errorf("guard before %v: running %v, %v, spawned %v after asking %d times", before, guarded, err, f.spawned, asked)
		}
	}
}

// Quien solo mira si hay guardián tiene su bloqueo un instante: no es motivo para parar
// el daemon.
func TestInstallIsNotConfusedByALook(t *testing.T) {
	f := &fakeSys{systemd: true}
	e := f.env(t, WSL)
	signals := control.NewWatcher(e.Forge)
	looking, err := TryLock(e.Forge.SupervisorLock())
	if err != nil {
		t.Fatal(err)
	}
	time.AfterFunc(20*time.Millisecond, func() { _ = looking.Unlock() })
	if err := Install(context.Background(), e); err != nil {
		t.Fatal(err)
	}
	if k, ok := signals.Check(); ok {
		t.Fatalf("signal %s", k)
	}
}

// El guardián lee el puerto al abrirlo: si se cambia en config.toml, reinstalar trae
// otro que abre el nuevo.
func TestInstallMovesTheGuardToAnotherPort(t *testing.T) {
	fastReceiverWait(t)
	ctx := context.Background()
	for _, p := range []Platform{Windows, WSL} {
		f := &fakeSys{}
		e := f.env(t, p)
		write(t, e.Supervisor(), "")
		f.guard(t, &e)
		if _, err := Ensure(ctx, e); err != nil {
			t.Fatal(err)
		}
		if err := config.SaveTelemetryPort(e.Forge.Config(), 47350); err != nil {
			t.Fatal(err)
		}
		// En Windows, Install escribe en el registro: aquí, solo lo del guardián.
		if err := checkGuard(ctx, e); err != nil || f.open.Load() != 47350 || len(f.spawned) != 2 {
			t.Errorf("%s: %v, port %d, spawned %v", p, err, f.open.Load(), f.spawned)
		}
		if p != WSL {
			continue
		}
		if err := config.SaveTelemetryPort(e.Forge.Config(), 47351); err != nil {
			t.Fatal(err)
		}
		if err := Install(ctx, e); err != nil || f.open.Load() != 47351 {
			t.Errorf("install: %v, port %d", err, f.open.Load())
		}
	}
}

// Un guardián recién lanzado tiene el puerto antes de que conteste su receptor. No es el
// de otra distro: se le espera, y no se elige otro puerto.
func TestInstallWaitsForAGuardThatIsStarting(t *testing.T) {
	ctx := context.Background()
	f := &fakeSys{}
	e := f.env(t, WSL)
	f.guard(t, &e)
	if _, err := Ensure(ctx, e); err != nil {
		t.Fatal(err)
	}
	f.silent = 3
	if err := Install(ctx, e); err != nil {
		t.Fatal(err)
	}
	if cfg, err := config.Load(e.Forge.Config()); err != nil || cfg.Telemetry.Port != 47319 || len(f.spawned) != 1 {
		t.Fatalf("port %d, %v, spawned %v", cfg.Telemetry.Port, err, f.spawned)
	}
}

// En WSL, sin puerto en config.toml, el de Windows no vale: comparten la red.
func TestTelemetryPort(t *testing.T) {
	h := home.At(t.TempDir())
	if err := h.Ensure(); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WSL_DISTRO_NAME", "test")
	want := config.DefaultPort
	if runtime.GOOS == "linux" {
		want = config.FirstWSLPort
	}
	t.Setenv(home.DevEnv, "")
	if got, err := TelemetryPort(h); err != nil || got != want {
		t.Errorf("port %d, %v, want %d", got, err, want)
	}
	if err := config.SaveTelemetryPort(h.Config(), 47400); err != nil {
		t.Fatal(err)
	}
	if got, err := TelemetryPort(h); err != nil || got != 47400 {
		t.Errorf("port %d, %v", got, err)
	}
}

// Windows no deja borrar la carpeta de trabajo de un proceso en marcha, y estos no salen:
// no se quedan con la del comando que los lanzó.
func TestSpawnLeavesTheFolderOfTheCommand(t *testing.T) {
	const out = "FORGE_TEST_WRITE_CWD"
	if p := os.Getenv(out); p != "" {
		dir, _ := os.Getwd()
		_ = os.WriteFile(p+".tmp", []byte(dir), 0o644)
		_ = os.Rename(p+".tmp", p)
		return
	}
	file := filepath.Join(t.TempDir(), "cwd")
	t.Setenv(out, file)
	project := t.TempDir()
	t.Chdir(project)
	if err := Spawn(os.Args[0], "-test.run=^TestSpawnLeavesTheFolderOfTheCommand$"); err != nil {
		t.Fatal(err)
	}
	await(t, func() bool { return fileExists(file) })
	got, err := os.Stat(read(t, file))
	if err != nil {
		t.Fatal(err)
	}
	want, err := os.Stat(filepath.Dir(os.Args[0]))
	if err != nil {
		t.Fatal(err)
	}
	if !os.SameFile(got, want) {
		t.Errorf("working folder %s, want the one of the binary", read(t, file))
	}
}

// Los procesos que lanzó el guardián tardan en salir más que él. Con los suyos aún en
// marcha, las unidades de systemd encontrarían sus bloqueos tomados.
func TestInstallWaitsForWhatTheGuardLaunched(t *testing.T) {
	for name, lock := range map[string]func(home.Home) string{"daemon": home.Home.DaemonLock, "receiver": home.Home.ReceiverLock} {
		f := &fakeSys{systemd: true}
		e := f.env(t, WSL)
		signals, left := control.NewWatcher(e.Forge), make(chan struct{})
		hold(t, e.Forge.SupervisorLock(), func() { close(left) }, signals)
		hold(t, lock(e.Forge), func() { <-left; time.Sleep(400 * time.Millisecond) }, signals)
		run, installed := e.Run, 0
		e.Run = func(ctx context.Context, cmd string, args ...string) error {
			if !slices.Contains(args, "show-environment") { // solo pregunta si hay systemd
				installed++
				if held, err := Held(lock(e.Forge)); err != nil || held {
					t.Errorf("%s: %v with the old one still running (%v)", name, args, err)
				}
			}
			return run(ctx, cmd, args...)
		}
		if err := Install(context.Background(), e); err != nil || installed == 0 {
			t.Errorf("%s: %v after %d commands", name, err, installed)
		}
	}
}

// Otro comando lanzó un guardián justo después de la señal: para él es vieja, y hay que
// repetirla.
func TestInstallStopsAGuardStartedAfterTheSignal(t *testing.T) {
	defer func(d time.Duration) { guardStop = d }(guardStop)
	guardStop = 10 * time.Second
	f := &fakeSys{systemd: true}
	e := f.env(t, WSL)
	// El relevo, sin soltar el bloqueo entre los dos: si no, Install podría adelantarse.
	second := make(chan struct{})
	l, err := TryLock(e.Forge.SupervisorLock())
	if err != nil {
		t.Fatal(err)
	}
	end, done := make(chan struct{}), make(chan struct{})
	first := control.NewWatcher(e.Forge)
	go func() {
		defer close(done)
		if _, ok := first.Wait(end, 10*time.Millisecond); ok {
			close(second)
			control.NewWatcher(e.Forge).Wait(end, 10*time.Millisecond)
		}
		_ = l.Unlock()
	}()
	defer func() { close(end); <-done }()
	if err := Install(context.Background(), e); err != nil {
		t.Fatal(err)
	}
	select {
	case <-second:
	default:
		t.Error("the first guard was not asked to stop")
	}
}

// Un puerto ocupado es del Forge de este centro solo si contesta su id, aunque no pueda
// escribir. Uno que no contesta solo se espera si hay un guardián que lo pueda tener.
func TestOurPort(t *testing.T) {
	for name, tc := range map[string]struct {
		silent            int
		full, guard, want bool
	}{
		"answers":               {want: true},
		"full disk":             {full: true, want: true},
		"silent":                {silent: 1},
		"silent with the guard": {silent: 1, guard: true, want: true},
	} {
		f := &fakeSys{silent: tc.silent, full: tc.full}
		e := f.env(t, WSL)
		f.open.Store(47319)
		if tc.guard {
			hold(t, e.Forge.SupervisorLock(), func() {}, control.NewWatcher(e.Forge))
		}
		if got := e.ours(context.Background(), 47319); got != tc.want {
			t.Errorf("%s: %v", name, got)
		}
		if !tc.guard && fileExists(e.Forge.SupervisorLock()) {
			t.Errorf("%s: looking for the guard has created its lock", name)
		}
	}
}

// Sin ningún puerto libre no se culpa al guardián, que no tiene cuál abrir.
func TestInstallSaysThereIsNoPortLeft(t *testing.T) {
	fastReceiverWait(t)
	f := &fakeSys{busy: map[int]bool{}}
	for p := range wslPorts {
		f.busy[config.FirstWSLPort+p] = true
	}
	e := f.env(t, WSL)
	f.guard(t, &e)
	if err := Install(context.Background(), e); !errors.Is(err, ErrPortBusy) || !strings.Contains(err.Error(), "47319 a 47418") {
		t.Fatal(err)
	}
}

func TestInstallSaysTheGuardIsStuck(t *testing.T) {
	defer func(d time.Duration) { guardStop = d }(guardStop)
	guardStop = 500 * time.Millisecond
	// El guardián, o el daemon que lanzó.
	for _, lock := range []func(home.Home) string{home.Home.SupervisorLock, home.Home.DaemonLock} {
		f := &fakeSys{systemd: true}
		e := f.env(t, WSL)
		l, err := TryLock(lock(e.Forge))
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = l.Unlock() }()
		if lock(e.Forge) != e.Forge.SupervisorLock() {
			hold(t, e.Forge.SupervisorLock(), func() {}, control.NewWatcher(e.Forge))
		}
		if err := Install(context.Background(), e); !errors.Is(err, errGuardStuck) || fileExists(e.userUnit("forge-receiver.socket")) {
			t.Fatalf("install = %v", err)
		}
	}
}

// Con el daemon vivo y el guardián muerto no llega nada: forge doctor lo dice.
func TestCheckMissesTheGuard(t *testing.T) {
	ctx := context.Background()
	f := &fakeSys{}
	e := f.env(t, WSL)
	write(t, filepath.Join(e.UserHome, ".profile"), profileBlock(e))
	l, err := TryLock(e.Forge.DaemonLock())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = l.Unlock() }()
	if st, err := Check(ctx, e); err != nil || !st.Running || len(st.Problems) != 1 {
		t.Fatalf("%+v, %v", st, err)
	}
	f.guard(t, &e)
	if _, err := Ensure(ctx, e); err != nil {
		t.Fatal(err)
	}
	if st, err := Check(ctx, e); err != nil || len(st.Problems) != 0 {
		t.Fatalf("%+v, %v", st, err)
	}
}

// Y solo se echa en falta donde lo tiene que haber: con el servicio instalado y en
// marcha, y sin systemd.
func TestCheckDoesNotMissTheGuardElsewhere(t *testing.T) {
	ctx := context.Background()
	for name, tc := range map[string]struct {
		platform           Platform
		installed, running bool
	}{
		"systemd":       {Linux, true, true},
		"not installed": {WSL, false, true},
		"stopped":       {WSL, true, false},
	} {
		f := &fakeSys{systemd: tc.platform == Linux}
		e := f.env(t, tc.platform)
		if tc.platform == Linux {
			if err := installSystemd(ctx, e); err != nil {
				t.Fatal(err)
			}
		} else if tc.installed {
			write(t, filepath.Join(e.UserHome, ".profile"), profileBlock(e))
		}
		if tc.running {
			hold(t, e.Forge.DaemonLock(), func() {}, control.NewWatcher(e.Forge))
		}
		if st, err := Check(ctx, e); err != nil || st.Installed != tc.installed || st.Running != tc.running || len(st.Problems) != 0 {
			t.Errorf("%s: %+v, %v", name, st, err)
		}
	}
	// El guardián solo, con el daemon aún por arrancar, también es Forge en marcha.
	e := (&fakeSys{}).env(t, WSL)
	hold(t, e.Forge.SupervisorLock(), func() {}, control.NewWatcher(e.Forge))
	if running, err := Running(e); err != nil || !running {
		t.Errorf("running = %v, %v", running, err)
	}
}

// Un terminal que se cierra al instante no se lleva por delante el arranque.
func TestProfileBlockOutlivesTheTerminal(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell blocks are for WSL")
	}
	dir := t.TempDir()
	e := (&fakeSys{}).env(t, WSL)
	for shell, block := range map[string]func(Env) string{"bash": profileBlock, "fish": fishBlock} {
		if _, err := exec.LookPath(shell); err != nil {
			t.Logf("%s is not installed", shell)
			continue
		}
		done := filepath.Join(dir, shell+" done")
		e.Exe = filepath.Join(dir, "it's "+shell)
		// Tarda, y mientras tanto le llega lo que manda un terminal al cerrarse.
		write(t, e.Exe, "#!/bin/sh\necho $$ > '"+done+".pid'\nsleep 0.5\necho \"$@\" > '"+done+"'\n")
		if err := os.Chmod(e.Exe, 0o755); err != nil {
			t.Fatal(err)
		}
		if out, err := exec.Command(shell, "-c", block(e)).CombinedOutput(); err != nil {
			t.Fatalf("%s: %v: %s", shell, err, out)
		}
		await(t, func() bool { return fileExists(done + ".pid") })
		if out, err := exec.Command("sh", "-c", "kill -HUP $(cat '"+done+".pid')").CombinedOutput(); err != nil {
			t.Fatalf("%s: %v: %s", shell, err, out)
		}
		await(t, func() bool { return fileExists(done) })
		if got := read(t, done); got != "daemon --ensure\n" {
			t.Errorf("%s ran %q", shell, got)
		}
	}
}

func await(t *testing.T, cond func() bool) {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); !cond(); time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("timeout")
		}
	}
}

// Cada shell lee sus ficheros: .bash_profile tapa a .profile, y fish no lee ninguno.
func TestWSLProfilesOfEveryShell(t *testing.T) {
	ctx := context.Background()
	f := &fakeSys{}
	e := f.env(t, WSL)
	f.guard(t, &e)
	home := func(n string) string { return filepath.Join(e.UserHome, filepath.FromSlash(n)) }
	fish := home(".config/fish/conf.d/forge.fish")
	write(t, home(".bash_profile"), "# mine\n")
	write(t, home(".config/fish/conf.d/mine.fish"), "")
	if err := Install(ctx, e); err != nil {
		t.Fatal(err)
	}
	for p, want := range map[string]string{
		home(".profile"): profileBlock(e), home(".bash_profile"): "# mine\n" + profileBlock(e), fish: fishBlock(e),
	} {
		if got := read(t, p); got != want {
			t.Errorf("%s =\n%s", p, got)
		}
	}
	// Lo que alguien añada al de Forge no se borra con él.
	write(t, fish, fishBlock(e)+"# mine\n")
	if fileExists(home(".zshrc")) || fileExists(home(".bashrc")) {
		t.Error("only .profile is created")
	}
	if st, err := Check(ctx, e); err != nil || len(st.Problems) != 0 {
		t.Errorf("check = %+v, %v", st, err)
	}
	if err := Uninstall(ctx, e); err != nil {
		t.Fatal(err)
	}
	if got := read(t, home(".bash_profile")); got != "# mine\n" || read(t, fish) != "# mine\n" || !fileExists(home(".profile")) {
		t.Errorf("after uninstall: %q, forge.fish %q, .profile %v", got, read(t, fish), fileExists(home(".profile")))
	}
	write(t, fish, fishBlock(e))
	if err := Uninstall(ctx, e); err != nil || fileExists(fish) {
		t.Errorf("forge.fish %v, %v", fileExists(fish), err)
	}
}
