package service

import (
	"context"
	"errors"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/config"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/receiver"
)

func fastReceiverWait(t *testing.T) {
	t.Helper()
	w := receiverWait
	receiverWait = 0
	t.Cleanup(func() { receiverWait = w })
}

func TestReceiverSystemd(t *testing.T) {
	ctx := context.Background()
	f := &fakeSys{systemd: true}
	e := f.env(t, Linux)
	e.Exe = "/home/ana/my bin/forge"
	if err := InstallReceiver(ctx, e); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(e.UserHome, ".config", "systemd", "user")
	if got, want := read(t, filepath.Join(dir, "forge-receiver.socket")), `# Lo gestiona Forge (forge setup / forge uninstall).
[Unit]
Description=Forge: puerto de telemetría de las herramientas de IA

[Socket]
ListenStream=127.0.0.1:47318
TriggerLimitIntervalSec=0

[Install]
WantedBy=sockets.target
`; got != want {
		t.Errorf("socket:\n%s", got)
	}
	if got, want := read(t, filepath.Join(dir, "forge-receiver.service")), `# Lo gestiona Forge (forge setup / forge uninstall).
[Unit]
Description=Forge: receptor de telemetría
StartLimitIntervalSec=0

[Service]
ExecStart="/home/ana/my bin/forge" receiver --socket systemd
Restart=on-failure
RestartSec=200ms
`; got != want {
		t.Errorf("service:\n%s", got)
	}
	want := []string{"show-environment", "stop forge-receiver.service forge-receiver.socket", "daemon-reload", "enable forge-receiver.socket", "start forge-receiver.socket"}
	for i := range want {
		want[i] = "systemctl --user " + want[i]
	}
	if !slices.Equal(f.cmds, want) {
		t.Fatalf("cmds = %v", f.cmds)
	}
	checkReinstall(t, f, e, "systemctl --user stop forge-receiver.service forge-receiver.socket")
	noLinks(t, e)
}

func TestReceiverLaunchd(t *testing.T) {
	ctx := context.Background()
	f := &fakeSys{}
	e := f.env(t, MacOS)
	if err := InstallReceiver(ctx, e); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(e.UserHome, "Library", "LaunchAgents", "com.hiberus.forge.receiver.plist")
	got := strings.Join(strings.Fields(read(t, path)), "")
	for _, want := range []string{
		"<key>Label</key><string>com.hiberus.forge.receiver</string>",
		"<string>receiver</string><string>--socket</string><string>launchd</string>",
		"<key>SockNodeName</key><string>127.0.0.1</string><key>SockFamily</key><string>IPv4</string><key>SockServiceName</key><string>47318</string>",
		"<key>inetdCompatibility</key><dict><key>Wait</key><true/></dict>",
		"<key>RunAtLoad</key><true/>", "<key>KeepAlive</key><true/>", "<key>ThrottleInterval</key><integer>1</integer>",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("plist lacks %q:\n%s", want, read(t, path))
		}
	}
	// Background frena el disco y los temporizadores; FORGE_HOME es solo de pruebas.
	if strings.Contains(got, "ProcessType") || strings.Contains(got, home.DevEnv) {
		t.Errorf("plist:\n%s", read(t, path))
	}
	if !slices.Equal(f.cmds, []string{"launchctl bootout gui/501/com.hiberus.forge.receiver", "launchctl bootstrap gui/501 " + path}) {
		t.Fatalf("cmds = %v", f.cmds)
	}
	checkReinstall(t, f, e, "launchctl bootout gui/501/com.hiberus.forge.receiver")
}

// checkReinstall: reinstalar sin cambios no cierra el puerto; con otro binario, sí,
// una vez. closing es la orden que lo cierra. Acaba con el receptor desinstalado.
func checkReinstall(t *testing.T, f *fakeSys, e Env, closing string) {
	t.Helper()
	fastReceiverWait(t)
	ctx := context.Background()
	installs := func(what string, closes bool) {
		t.Helper()
		f.cmds = nil
		if err := InstallReceiver(ctx, e); err != nil {
			t.Fatalf("%s: %v", what, err)
		}
		if slices.Contains(f.cmds, closing) != closes {
			t.Fatalf("%s: cmds = %v", what, f.cmds)
		}
	}
	installs("no changes", false)
	if st, err := CheckReceiver(ctx, e); err != nil || !st.Installed || st.Err != nil {
		t.Fatalf("check = %+v, %v", st, err)
	}
	f.full, f.cmds = true, nil
	if err := InstallReceiver(ctx, e); !errors.Is(err, receiver.ErrNotWritable) || slices.Contains(f.cmds, closing) {
		t.Fatalf("full disk: %v, cmds %v", err, f.cmds)
	}
	f.full = false
	// Atascado, o sin poder arrancar: lo que espera en la cola del puerto no se corta.
	f.silent = 1
	installs("no changes, and it takes a while to answer", false)
	f.silent, f.cmds = 10, nil
	if err := InstallReceiver(ctx, e); !errors.Is(err, receiver.ErrSilent) || slices.Contains(f.cmds, closing) {
		t.Fatalf("silent: %v, cmds %v", err, f.cmds)
	}
	f.silent = 0
	f.open.Store(0)
	installs("no changes, but the port is closed", true)
	e.Exe += "2"
	if st, err := CheckReceiver(ctx, e); err != nil || st.Installed {
		t.Fatalf("another binary: check = %+v, %v", st, err)
	}
	installs("another binary", true)

	// Un puerto nuevo que tiene otro: se queda como estaba.
	write(t, e.Forge.Config(), "[telemetry]\nport = 50000\n")
	f.busy = map[int]bool{50000: true}
	f.cmds = nil
	if err := InstallReceiver(ctx, e); !errors.Is(err, ErrPortBusy) || slices.Contains(f.cmds, closing) || f.open.Load() != config.DefaultPort {
		t.Fatalf("busy port: %v, cmds %v", err, f.cmds)
	}
	f.busy = nil
	installs("another port", true)
	if f.open.Load() != 50000 {
		t.Fatalf("open port = %d", f.open.Load())
	}

	// Con las definiciones borradas y el servicio en marcha, el puerto es de este
	// Forge y no de otro programa: se reinstala, y se desinstala.
	h := e.holder(50000)
	forget := func() {
		t.Helper()
		for _, d := range h.defs {
			if err := os.Remove(d.path); err != nil {
				t.Fatal(err)
			}
		}
	}
	for _, full := range []bool{false, true} {
		forget()
		f.full, f.cmds = full, nil
		if err := InstallReceiver(ctx, e); full != errors.Is(err, receiver.ErrNotWritable) || (!full && err != nil) || !slices.Contains(f.cmds, closing) || !h.upToDate(h.onDisk()) {
			t.Fatalf("without definitions, full disk %v: %v, cmds %v", full, err, f.cmds)
		}
	}
	forget()
	if err := UninstallReceiver(ctx, e); err != nil || f.open.Load() != 0 {
		t.Fatalf("uninstall without definitions: %v, port %d", err, f.open.Load())
	}
	f.full = false
	installs("again", true)
	f.cmds = nil
	if err := UninstallReceiver(ctx, e); err != nil || len(h.onDisk()) != 0 || f.open.Load() != 0 {
		t.Fatalf("uninstall: %v", err)
	}
}

// Con el .socket deshabilitado a mano, se habilita sin cerrar el puerto.
func TestReceiverEnablesADisabledSocket(t *testing.T) {
	ctx := context.Background()
	f := &fakeSys{systemd: true}
	e := f.env(t, Linux)
	if err := InstallReceiver(ctx, e); err != nil {
		t.Fatal(err)
	}
	for _, silent := range []int{0, 1} { // también si tarda en contestar
		f.cmds, f.fail, f.silent = nil, "systemctl --user is-enabled", silent
		if err := InstallReceiver(ctx, e); err != nil || f.cmds[len(f.cmds)-1] != "systemctl --user enable forge-receiver.socket" || f.open.Load() == 0 {
			t.Fatalf("%v, %v", err, f.cmds)
		}
	}
}

func TestInstallKeepsTheDaemonWithoutTheReceiver(t *testing.T) {
	fastReceiverWait(t)
	ctx := context.Background()
	f := &fakeSys{systemd: true, busy: map[int]bool{config.DefaultPort: true}}
	e := f.env(t, Linux)
	err := Install(ctx, e)
	if !errors.As(err, new(*ReceiverError)) || !errors.Is(err, ErrPortBusy) || !strings.Contains(err.Error(), "47318") {
		t.Fatalf("err = %v", err)
	}
	if !fileExists(e.unitPath()) || fileExists(e.userUnit("forge-receiver.socket")) {
		t.Fatal("want the daemon installed, and nothing of the receiver")
	}
}

// Lo que ve la persona en forge setup y en forge service install, entero.
func TestInstallSaysWhyItCannotReceive(t *testing.T) {
	fastReceiverWait(t)
	const silent = "Forge no puede recibir telemetría en este equipo: el receptor no contesta; mira por qué en ~/forge/logs"
	const full = "Forge no puede recibir telemetría en este equipo: no se puede escribir en ~/forge/telemetry; libera espacio en el disco o revisa los permisos de la carpeta, y seguirá solo"
	const busy = "Forge no puede recibir telemetría en este equipo: otro programa, o el Forge de otra cuenta, usa el puerto de telemetría (47318)"
	for name, tc := range map[string]struct {
		installed bool // ya lo estaba, y nada cambia
		fail      string
		probes    []error // lo que contesta el puerto, en orden; el último se repite
		cause     error
		want      string
	}{
		"silent":                    {true, "", []error{receiver.ErrSilent}, receiver.ErrSilent, silent},
		"silent, first install":     {false, "", []error{receiver.ErrClosed, receiver.ErrSilent}, receiver.ErrSilent, silent},
		"disk full":                 {true, "", []error{receiver.ErrNotWritable}, receiver.ErrNotWritable, full},
		"disk full, first install":  {false, "", []error{receiver.ErrClosed, receiver.ErrNotWritable}, receiver.ErrNotWritable, full},
		"silent, then disk full":    {true, "", []error{receiver.ErrSilent, receiver.ErrNotWritable}, receiver.ErrNotWritable, full},
		"silent, then another's":    {true, "", []error{receiver.ErrSilent, receiver.ErrTaken}, ErrPortBusy, busy},
		"another's, once installed": {false, "", []error{receiver.ErrClosed, receiver.ErrTaken}, ErrPortBusy, busy},
		"the system does not open it": {
			false, "systemctl --user daemon-reload", []error{receiver.ErrClosed}, receiver.ErrClosed,
			"Forge no puede recibir telemetría en este equipo: no se ha abierto el puerto de telemetría; ejecuta forge setup otra vez (install receiver units: failed)",
		},
	} {
		t.Run(name, func(t *testing.T) {
			ctx := context.Background()
			f := &fakeSys{systemd: true}
			e := f.env(t, Linux)
			if tc.installed {
				if err := Install(ctx, e); err != nil {
					t.Fatal(err)
				}
			}
			f.fail, f.failTimes = tc.fail, 1
			probes := tc.probes
			e.Probe = func(context.Context, int, string) error {
				err := probes[0]
				if len(probes) > 1 {
					probes = probes[1:]
				}
				return err
			}
			err := Install(ctx, e)
			if !errors.As(err, new(*ReceiverError)) || !errors.Is(err, tc.cause) || err.Error() != tc.want {
				t.Fatalf("got  %v\nwant %s", err, tc.want)
			}
		})
	}
}

// Recién desinstalado, macOS no deja abrir el puerto durante un rato, aunque nadie
// escuche: no es de otro programa.
func TestReinstallRightAfterUninstalling(t *testing.T) {
	ctx := context.Background()
	f := &fakeSys{}
	e := f.env(t, MacOS)
	e.PortFree = func(int) bool { return false }
	if err := InstallReceiver(ctx, e); err != nil {
		t.Fatal(err)
	}
}

func TestLinuxWithoutSystemd(t *testing.T) {
	ctx := context.Background()
	f := &fakeSys{}
	e := f.env(t, Linux)
	if err := Install(ctx, e); !errors.Is(err, ErrNoSystemd) {
		t.Fatalf("install = %v", err)
	}
	if fileExists(e.unitPath()) || fileExists(e.userUnit("forge-receiver.socket")) {
		t.Fatal("nothing must be written")
	}
	// Y --ensure lanza solo el daemon.
	if _, err := Ensure(ctx, e); err != nil || !slices.Equal(f.spawned, []string{"forge daemon"}) {
		t.Fatalf("ensure = %v, %v", err, f.spawned)
	}
}

// Cada distro de WSL elige el primer puerto libre, una vez.
func TestWSLChoosesItsPortOnce(t *testing.T) {
	ctx := context.Background()
	f := &fakeSys{systemd: true, busy: map[int]bool{47319: true, 47320: true}}
	e := f.env(t, WSL)
	for range 2 {
		if err := InstallReceiver(ctx, e); err != nil {
			t.Fatal(err)
		}
		if cfg, err := config.Load(e.Forge.Config()); err != nil || cfg.Telemetry.Port != 47321 {
			t.Fatalf("port = %d, %v", cfg.Telemetry.Port, err)
		}
		f.busy = nil // al volver a instalar, los de antes ya están libres
	}
	if !strings.Contains(read(t, e.userUnit("forge-receiver.socket")), "127.0.0.1:47321\n") {
		t.Fatal("the unit must carry the chosen port")
	}

	// Sin config.toml se queda el instalado, aunque otro anterior esté libre: las
	// herramientas apuntan a él.
	if err := os.Remove(e.Forge.Config()); err != nil {
		t.Fatal(err)
	}
	f.cmds = nil
	if err := InstallReceiver(ctx, e); err != nil || f.open.Load() != 47321 || slices.Contains(f.cmds, "systemctl --user stop forge-receiver.service forge-receiver.socket") {
		t.Fatalf("without config.toml: %v, port %d, cmds %v", err, f.open.Load(), f.cmds)
	}
	if cfg, err := config.Load(e.Forge.Config()); err != nil || cfg.Telemetry.Port != 47321 {
		t.Fatalf("port = %d, %v", cfg.Telemetry.Port, err)
	}
}

// Una prueba con servicios de verdad no toca el Forge de quien la lanza.
func TestReceiverNameIsolatesTests(t *testing.T) {
	for _, p := range []Platform{MacOS, Linux} {
		f := &fakeSys{systemd: true}
		e := f.env(t, p)
		e.ReceiverName = "forge-viability-x"
		for _, d := range e.holder(1).defs {
			if !strings.HasPrefix(filepath.Base(d.path), "forge-viability-x.") {
				t.Errorf("%s: path = %s", p, d.path)
			}
		}
		text := e.holder(1).defs[len(e.holder(1).defs)-1].text
		if !strings.Contains(text, home.DevEnv) || strings.Contains(text, "com.hiberus.forge.receiver<") {
			t.Errorf("%s:\n%s", p, text)
		}
	}
}

func TestPortFree(t *testing.T) {
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	_, port, _ := net.SplitHostPort(l.Addr().String())
	n, _ := strconv.Atoi(port)
	if portFree(n) {
		t.Fatal("somebody listens on it")
	}
	_ = l.Close()
	if !portFree(n) {
		t.Fatal("nobody listens on it")
	}
}

func TestStoppedWaitsForTheReceiver(t *testing.T) {
	f := &fakeSys{}
	e := f.env(t, Linux)
	l, err := TryLock(e.Forge.ReceiverLock())
	if err != nil {
		t.Fatal(err)
	}
	if ok, err := Stopped(e); err != nil || ok {
		t.Fatalf("stopped = %v, %v", ok, err)
	}
	_ = l.Unlock()
	if ok, err := Stopped(e); err != nil || !ok {
		t.Fatalf("stopped = %v, %v", ok, err)
	}
}

// Si no arranca con la sesión no está instalado del todo; y sin systemd nadie guarda
// el puerto.
func TestCheckReceiverOnLinux(t *testing.T) {
	ctx := context.Background()
	f := &fakeSys{systemd: true}
	e := f.env(t, Linux)
	if err := InstallReceiver(ctx, e); err != nil {
		t.Fatal(err)
	}
	f.fail = "systemctl --user is-enabled"
	if st, err := CheckReceiver(ctx, e); err != nil || st.Installed {
		t.Errorf("not enabled: %+v, %v", st, err)
	}
	f.systemd = false
	if _, err := CheckReceiver(ctx, e); !errors.Is(err, ErrNoSystemd) {
		t.Errorf("without systemd: %v", err)
	}
}

func TestUnitsFollowXDG(t *testing.T) {
	e := (&fakeSys{}).env(t, Linux)
	e.Getenv = func(name string) string { return map[string]string{"XDG_CONFIG_HOME": "/xdg"}[name] }
	if got, want := e.unitPath(), filepath.Join("/xdg", "systemd", "user", unitName); got != want {
		t.Errorf("unit in %s, want %s", got, want)
	}
}
