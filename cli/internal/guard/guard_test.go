package guard

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/config"
	"github.com/hiberus-industria/forge/cli/internal/control"
	"github.com/hiberus-industria/forge/cli/internal/guard/guardtest"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/receiver"
	"github.com/hiberus-industria/forge/cli/internal/service"
)

// Estas pruebas lanzan un forge de verdad como receptor y como daemon, en un centro
// temporal y sin sesión: no lee ni envía nada de quien las lanza.

// guardHelper hace de este binario de pruebas un guardián; vale lo que espera sin
// envíos para renovarse.
const guardHelper = "FORGE_TEST_GUARD"

// stuckHelper lo hace uno que no hace caso a nadie.
const stuckHelper = "FORGE_TEST_STUCK"

func TestMain(m *testing.M) {
	if os.Getenv(stuckHelper) != "" {
		signal.Ignore(os.Interrupt)
		fmt.Println("ready")
		time.Sleep(time.Minute)
		os.Exit(0)
	}
	quiet, err := time.ParseDuration(os.Getenv(guardHelper))
	if err != nil {
		os.Exit(m.Run())
	}
	renewAfter, renewPoll = quiet, 50*time.Millisecond
	forge := os.Args[1]
	if err := Main(context.Background(), "test", forge, forge, service.GuardCommand); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	os.Exit(0)
}

// bench es una instalación en una carpeta temporal.
type bench struct {
	*guardtest.Signals
	home home.Home
	exe  string
	port int
	env  []string
}

func newBench(t *testing.T, root string) *bench {
	t.Helper()
	dir := t.TempDir()
	b := &bench{exe: filepath.Join(dir, "bin", "forge"+suffix()), home: home.At(filepath.Join(root, "forge"))}
	must(t, b.home.Ensure())
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	must(t, err)
	b.port = l.Addr().(*net.TCPAddr).Port
	must(t, l.Close())
	b.Signals = &guardtest.Signals{Home: b.home, Port: b.port}
	must(t, config.SaveTelemetryPort(b.home.Config(), b.port))
	must(t, config.SaveServerURL(b.home.Config(), "http://127.0.0.1:1"))
	// Ni la carpeta de la persona ni su configuración.
	b.env = slices.DeleteFunc(os.Environ(), func(kv string) bool {
		return strings.HasPrefix(kv, "XDG_") || strings.HasPrefix(kv, "OTEL_") || strings.HasPrefix(kv, "CLAUDE") || strings.HasPrefix(kv, "FORGE_")
	})
	b.env = append(b.env, "HOME="+root, "USERPROFILE="+root)
	t.Setenv(home.DevEnv, b.home.Root())
	t.Cleanup(func() {
		must(t, control.Send(b.home, control.Stop))
		waitFor(t, "everything stopped", func() bool {
			for _, l := range []string{b.home.SupervisorLock(), b.home.ReceiverLock(), b.home.DaemonLock()} {
				if held, err := service.Held(l); err != nil || held {
					return false
				}
			}
			return true
		})
		if t.Failed() {
			logs, _ := filepath.Glob(filepath.Join(b.home.Logs(), "*"))
			for _, l := range logs {
				t.Logf("%s:\n%s", l, read(l))
			}
		}
		removeAll(b.home.Root())
	})
	return b
}

// removeAll insiste: en Windows un proceso que acaba de soltar su bloqueo aún puede
// tener ficheros abiertos.
func removeAll(dir string) {
	for range 50 {
		if os.RemoveAll(dir) == nil {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
}

func suffix() string {
	if runtime.GOOS == "windows" {
		return ".exe"
	}
	return ""
}

func buildForge(t *testing.T, out, version, revision string) {
	t.Helper()
	const pkg = "github.com/hiberus-industria/forge/cli"
	ld := "-X main.version=" + version + " -X " + pkg + "/internal/guard.Revision=" + revision
	for bin, cmd := range map[string]string{out: "forge", filepath.Join(filepath.Dir(out), service.SupervisorName): "forge-daemon"} {
		if cmd == "forge-daemon" && runtime.GOOS != "windows" {
			continue
		}
		if b, err := exec.Command("go", "build", "-ldflags", ld, "-o", bin, pkg+"/cmd/"+cmd).CombinedOutput(); err != nil {
			t.Fatalf("go build %s: %v\n%s", cmd, err, b)
		}
	}
}

// run lanza el guardián en este mismo proceso.
func (b *bench) run(t *testing.T) {
	t.Helper()
	done := make(chan struct{})
	go func() {
		defer close(done)
		run(context.Background(), b.config())
	}()
	t.Cleanup(func() {
		must(t, control.Send(b.home, control.Stop))
		<-done
	})
}

func (b *bench) config() options {
	return options{home: b.home, forge: b.exe, log: slog.New(slog.DiscardHandler), port: func() (int, error) { return b.port, nil }}
}

func (b *bench) probe(t *testing.T) error {
	t.Helper()
	id, err := b.home.EnsureID()
	must(t, err)
	return receiver.Probe(context.Background(), b.port, id)
}

func read(path string) string { b, _ := os.ReadFile(path); return string(b) }

// log junta los logs de un proceso.
func (b *bench) log(process string) (text string) {
	files, _ := filepath.Glob(filepath.Join(b.home.Logs(), process+"-*"))
	for _, f := range files {
		text += read(f)
	}
	return text
}

func (b *bench) receiver() (info control.ReceiverInfo) {
	_ = json.Unmarshal([]byte(read(b.home.ReceiverInfo())), &info)
	return info
}

func (b *bench) daemon() int {
	info, _, _ := control.ReadDaemonInfo(b.home)
	return info.PID
}

func kill(t *testing.T, pid int) {
	t.Helper()
	p, err := os.FindProcess(pid)
	must(t, err)
	must(t, p.Kill())
}

func TestNothingIsLostWhenTheReceiverFails(t *testing.T) {
	// En lo que parece una distro de WSL, donde un daemon suelto se para tras 30 min sin uso.
	t.Setenv("WSL_DISTRO_NAME", "test")
	b := newBench(t, t.TempDir())
	buildForge(t, b.exe, "1.0.0", Revision)
	b.run(t)
	waitFor(t, "receiver and daemon up", func() bool { return b.probe(t) == nil && b.daemon() != 0 })
	daemon := b.daemon()
	waitFor(t, "a daemon that does not stop on its own", func() bool { return strings.Contains(b.log("daemon"), "idle_exit=0s") })

	stop := b.Keep(t)
	for range 5 {
		was := b.receiver().PID
		kill(t, was)
		waitFor(t, "a new receiver", func() bool { return b.receiver().PID != was && b.probe(t) == nil })
	}
	stop()
	b.Stored(t)

	// Un receptor que no arranca: su bloqueo lo tiene otro. Los envíos esperan en
	// memoria, y /healthz no dice que el puerto atienda.
	was := b.receiver().PID
	kill(t, was)
	var other *service.Lock
	waitFor(t, "the lock of the receiver", func() bool {
		var err error
		if other, err = service.TryLock(b.home.ReceiverLock()); err == nil {
			return true
		}
		if pid := b.receiver().PID; pid != was { // se ha adelantado el siguiente
			was = pid
			kill(t, pid)
		}
		return false
	})
	waitFor(t, "no receiver", func() bool { return errors.Is(b.probe(t), receiver.ErrSilent) })
	// Otro programa toma el puerto que dejó: no le llega nada, que los envíos llevan el email.
	addrs := regexp.MustCompile(`address=(\S+)`).FindAllStringSubmatch(b.log("receiver"), -1)
	var stranger net.Listener
	waitFor(t, "the address of the dead receiver", func() bool {
		var err error
		stranger, err = net.Listen("tcp4", addrs[len(addrs)-1][1])
		return err == nil
	})
	var leaked atomic.Int64
	go func() {
		for {
			c, err := stranger.Accept()
			if err != nil {
				return
			}
			leaked.Add(1)
			_ = c.Close()
		}
	}()
	for range 3 {
		b.Send(t)
	}
	if err := b.probe(t); !errors.Is(err, receiver.ErrSilent) {
		t.Fatalf("probe = %v", err)
	}
	must(t, other.Unlock())
	b.Stored(t)
	_ = stranger.Close()
	if n := leaked.Load(); n != 0 {
		t.Errorf("another program got %d requests", n)
	}

	// Y uno muerto trae otro daemon.
	kill(t, daemon)
	waitFor(t, "a new daemon", func() bool { return b.daemon() != daemon })
}

// guardian lanza el guardián en su propio proceso, que renueva tras quiet sin envíos.
func (b *bench) guardian(t *testing.T, quiet time.Duration) (gone <-chan error, pid int) {
	t.Helper()
	cmd := exec.Command(os.Args[0], b.exe)
	cmd.Env = append(slices.Clone(b.env), home.DevEnv+"="+b.home.Root(), guardHelper+"="+quiet.String())
	cmd.Stderr = os.Stderr
	must(t, cmd.Start())
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	return done, cmd.Process.Pid
}

// Lo que hace forge update: los binarios nuevos en su sitio y la señal de reinicio.
func (b *bench) update(t *testing.T, version, revision string) {
	t.Helper()
	next := filepath.Join(t.TempDir(), filepath.Base(b.exe))
	buildForge(t, next, version, revision)
	must(t, os.Rename(b.exe, b.exe+"."+version+".aside"))
	must(t, os.Rename(next, b.exe))
	must(t, control.Send(b.home, control.Restart))
	waitFor(t, "receiver "+version, func() bool { return b.receiver().Version == version && b.probe(t) == nil })
	waitFor(t, "daemon "+version, func() bool { info, _, _ := control.ReadDaemonInfo(b.home); return info.Version == version })
}

func TestRenewsItselfOnlyWhenItChanges(t *testing.T) {
	b := newBench(t, t.TempDir())
	buildForge(t, b.exe, "1.0.0", Revision)
	const quiet = 3 * time.Second
	gone, _ := b.guardian(t, quiet)
	stays := func(what string, d time.Duration) {
		t.Helper()
		select {
		case err := <-gone:
			t.Fatalf("%s: the guard left: %v", what, err)
		case <-time.After(d):
		}
	}
	waitFor(t, "receiver and daemon up", func() bool { return b.probe(t) == nil && b.daemon() != 0 })

	// La misma revisión: ni con tráfico ni sin él.
	stop := b.Keep(t)
	b.update(t, "2.0.0", Revision)
	stop()
	if !strings.Contains(b.log("supervisor"), daemonExited) {
		t.Error("the log does not say that the daemon was replaced")
	}
	stays("same revision", quiet+time.Second)

	// Otra: no mientras lleguen envíos.
	stop = b.Keep(t)
	b.update(t, "3.0.0", Revision+"-next")
	stays("signals keep coming", quiet+time.Second)
	stop()
	b.Stored(t)
	daemon := b.daemon()

	// Las preguntas del daemon por el puerto no cuentan como envíos.
	asking, enough := context.WithCancel(context.Background())
	go func() {
		for asking.Err() == nil {
			_ = b.probe(t)
			time.Sleep(200 * time.Millisecond)
		}
	}()
	select {
	case err := <-gone:
		must(t, err)
	case <-time.After(30 * time.Second):
		t.Fatal("the guard did not leave")
	}
	enough()
	waitFor(t, "the new guard", func() bool { held, _ := service.Held(b.home.SupervisorLock()); return held && b.probe(t) == nil })
	if !strings.Contains(b.log("supervisor"), leavesThePort) {
		t.Error("the log does not say that another guard took over")
	}
	if got := b.daemon(); got != daemon {
		t.Errorf("daemon %d, want the same one (%d)", got, daemon)
	}
	b.Send(t)
	b.Stored(t)

	// El guardián nuevo se queda con el daemon que ya había: también lo actualiza.
	b.update(t, "4.0.0", Revision+"-next")
	if b.daemon() == daemon {
		t.Error("the daemon was not replaced")
	}
}

// Lo que escribe el guardián cuando sale un daemon que lanzó él, y cuando se renueva.
const (
	daemonExited  = `"process exited" process=daemon`
	leavesThePort = "leaving the port to the new guard"
)

// Matar solo al guardián cierra el puerto; el siguiente comando forge lo trae, con el
// daemon que seguía vivo y un solo receptor.
func TestTheNextCommandBringsAKilledGuardBack(t *testing.T) {
	if runtime.GOOS == "darwin" {
		t.Skip("launchd holds the port: no command starts a guard there")
	}
	root := t.TempDir()
	b := newBench(t, root)
	buildForge(t, b.exe, "1.0.0", Revision)
	gone, pid := b.guardian(t, time.Hour)
	waitFor(t, "receiver and daemon up", func() bool { return b.probe(t) == nil && b.daemon() != 0 })
	daemon, was := b.daemon(), b.receiver().PID
	kill(t, pid)
	if err := <-gone; err == nil {
		t.Fatal("the guard left on its own")
	}
	waitFor(t, "the orphan receiver leaves", func() bool { held, err := service.Held(b.home.ReceiverLock()); return err == nil && !held })
	if err := b.probe(t); !errors.Is(err, receiver.ErrClosed) {
		t.Fatalf("probe = %v", err)
	}

	// Cualquier comando, con sesión iniciada y sin FORGE_HOME, como el de una persona.
	// Fuera de Windows, en lo que parece una distro de WSL.
	must(t, os.WriteFile(b.home.Credentials(), []byte("{}"), 0o600))
	cmd := exec.Command(b.exe, "status")
	cmd.Env = append(slices.Clone(b.env), "WSL_DISTRO_NAME=test")
	out, err := cmd.CombinedOutput()
	t.Logf("forge status: %v\n%s", err, out)
	waitFor(t, "the port attended again", func() bool { return b.probe(t) == nil })
	if held, err := service.Held(b.home.SupervisorLock()); err != nil || !held {
		t.Fatalf("guard running = %v, %v", held, err)
	}
	if b.receiver().PID == was || b.daemon() != daemon {
		t.Errorf("receiver %d (was %d), daemon %d (was %d)", b.receiver().PID, was, b.daemon(), daemon)
	}
	b.Send(t)
	b.Stored(t)

	// El guardián nuevo no lanza otro daemon mientras vive aquel, y sí cuando muere.
	kill(t, daemon)
	waitFor(t, "a new daemon", func() bool { return b.daemon() != daemon })
	if strings.Contains(b.log("supervisor"), daemonExited) {
		t.Error("it launched a daemon with the old one still running")
	}
}

// Al renovarse no vuelve hasta dejar el sitio libre al nuevo: contesta lo que había
// aceptado, con el receptor aún en marcha, y espera a que este salga. El daemon sigue. Si
// mientras tanto llega la señal de parada, no hay guardián nuevo, y sale también el daemon.
func TestRunLeavesRoomForTheNewGuard(t *testing.T) {
	defer func(a, p, s, d time.Duration) { renewAfter, renewPoll, stopPoll, drainGrace = a, p, s, d }(renewAfter, renewPoll, stopPoll, drainGrace)
	renewAfter, renewPoll, stopPoll, drainGrace = 3*time.Second, 50*time.Millisecond, 10*time.Millisecond, 30*time.Second
	for _, stopped := range []bool{false, true} {
		t.Run(fmt.Sprintf("stopped %v", stopped), func(t *testing.T) {
			b := newBench(t, t.TempDir())
			buildForge(t, b.exe, "1.0.0", Revision+"-next")
			done := make(chan bool, 1)
			go func() { done <- run(context.Background(), b.config()) }()
			addr := fmt.Sprintf("127.0.0.1:%d", b.port)
			var c net.Conn // una pregunta a medias
			waitFor(t, "the port", func() (ok bool) {
				var err error
				c, err = net.Dial("tcp4", addr)
				return err == nil
			})
			defer func() { _ = c.Close() }()
			_, err := fmt.Fprintf(c, "GET /healthz HTTP/1.1\r\nHost: %s\r\n", addr)
			must(t, err)
			waitFor(t, "receiver and daemon up", func() bool { return b.probe(t) == nil && b.daemon() != 0 })
			waitFor(t, "the port closed", func() bool { return errors.Is(b.probe(t), receiver.ErrClosed) })
			held := func(path string) bool { h, err := service.Held(path); must(t, err); return h }
			if stopped {
				must(t, control.Send(b.home, control.Stop))
				waitFor(t, "the daemon stopped", func() bool { return !held(b.home.DaemonLock()) })
			}
			select {
			case <-done:
				t.Fatal("it did not wait for the answer")
			case <-time.After(300 * time.Millisecond):
			}
			_, err = c.Write([]byte("\r\n"))
			must(t, err)
			res, err := http.ReadResponse(bufio.NewReader(c), nil)
			must(t, err)
			_ = res.Body.Close()
			if want := map[bool]int{false: http.StatusOK, true: http.StatusServiceUnavailable}[stopped]; res.StatusCode != want {
				t.Errorf("status %d, want %d", res.StatusCode, want)
			}
			renew := <-done
			if r, d := held(b.home.ReceiverLock()), held(b.home.DaemonLock()); renew == stopped || r || d == stopped {
				t.Errorf("renew %v, receiver running %v, daemon running %v", renew, r, d)
			}
		})
	}
}

// Con la señal de parada salen los tres, el guardián el último, y no deja otro. Y con
// uno en marcha, un segundo se va sin error.
func TestStopsForGood(t *testing.T) {
	b := newBench(t, t.TempDir())
	buildForge(t, b.exe, "1.0.0", Revision)
	gone, _ := b.guardian(t, time.Hour)
	waitFor(t, "receiver and daemon up", func() bool { return b.probe(t) == nil && b.daemon() != 0 })
	second, _ := b.guardian(t, time.Hour)
	must(t, <-second)
	must(t, b.probe(t))
	must(t, control.Send(b.home, control.Stop))
	must(t, <-gone)
	for _, l := range []string{b.home.ReceiverLock(), b.home.DaemonLock()} {
		if held, err := service.Held(l); err != nil || held {
			t.Errorf("%s: still running (%v)", filepath.Base(l), err)
		}
	}
	if strings.Contains(b.log("supervisor"), leavesThePort) {
		t.Error("it left another guard")
	}
}

// Al que no sale cuando se le pide, se le mata.
func TestKillsAStuckProcess(t *testing.T) {
	cmd := exec.Command(os.Args[0], "stuck")
	cmd.Env = append(os.Environ(), stuckHelper+"=1")
	out, err := cmd.StdoutPipe()
	must(t, err)
	p, err := launch(cmd)
	must(t, err)
	_, err = bufio.NewReader(out).ReadString('\n')
	must(t, err)
	p.Stop()
	p.Kill()
	start := time.Now()
	if err := p.Wait(); err == nil || time.Since(start) > 30*time.Second {
		t.Fatalf("it left on its own: %v", err)
	}
}

// Uno por centro; que alguien mire si lo hay no le impide arrancar.
func TestOneGuardPerHome(t *testing.T) {
	h := home.At(t.TempDir())
	must(t, h.Ensure())
	looking, err := service.TryLock(h.SupervisorLock())
	must(t, err)
	time.AfterFunc(lockWait/5, func() { _ = looking.Unlock() })
	lock, err := lockGuard(h)
	must(t, err)
	if _, err := lockGuard(h); !errors.Is(err, service.ErrLocked) {
		t.Fatalf("second guard: %v", err)
	}
	must(t, lock.Unlock())
}

// Con el puerto ocupado insiste, y toma el que diga config.toml en cada intento.
func TestInsistsOnABusyPort(t *testing.T) {
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	must(t, err)
	free, err := net.Listen("tcp4", "127.0.0.1:0")
	must(t, err)
	var port, tries atomic.Int64
	var fourth time.Time
	var logged bytes.Buffer
	port.Store(int64(l.Addr().(*net.TCPAddr).Port))
	next := int64(free.Addr().(*net.TCPAddr).Port)
	must(t, free.Close())
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	start := time.Now()
	c := options{log: slog.New(slog.NewTextHandler(&logged, nil)), port: func() (int, error) {
		if tries.Add(1) == 4 {
			fourth = time.Now()
		}
		return int(port.Load()), nil
	}}
	go func() { defer close(done); c.serve(ctx, newForwarder()) }()
	answers := func(p int64) bool {
		res, err := http.Get(fmt.Sprintf("http://127.0.0.1:%d", p))
		if err != nil {
			return false
		}
		return res.Body.Close() == nil && res.StatusCode == http.StatusServiceUnavailable // sin receptor
	}
	waitFor(t, "a few tries", func() bool { return tries.Load() >= 5 })
	port.Store(next)
	waitFor(t, "the other port", func() bool { return answers(next) })
	cancel()
	<-done
	must(t, l.Close())
	if answers(next) {
		t.Fatal("the port is still open")
	}
	// Cada vez espera más, y lo dice una vez: puede estar ocupado durante días.
	if d := fourth.Sub(start); d < 7*listenFirst || strings.Count(logged.String(), "cannot hold the port") != 1 {
		t.Errorf("four tries in %s, log:\n%s", d, logged.String())
	}
}

// Al dejar el puerto, serve no vuelve hasta contestar y entregar lo que ya había
// aceptado: quien lo llama para el receptor y sale.
func TestServeFinishesWhatItAccepted(t *testing.T) {
	defer func(d time.Duration) { drainGrace = d }(drainGrace)
	drainGrace = 30 * time.Second
	serve := func() (f *forwarder, url string, leave func(), left chan struct{}) {
		free, err := net.Listen("tcp4", "127.0.0.1:0")
		must(t, err)
		port := free.Addr().(*net.TCPAddr).Port
		must(t, free.Close())
		ctx, cancel := context.WithCancel(context.Background())
		t.Cleanup(cancel)
		f, left = newForwarder(), make(chan struct{})
		o := options{log: slog.New(slog.DiscardHandler), port: func() (int, error) { return port, nil }}
		go func() { defer close(left); o.serve(ctx, f) }()
		url = fmt.Sprintf("http://127.0.0.1:%d", port)
		waitFor(t, "the port", func() bool {
			res, err := http.Get(url)
			return err == nil && res.Body.Close() == nil
		})
		return f, url, cancel, left
	}
	stays := func(left chan struct{}) {
		t.Helper()
		select {
		case <-left:
			t.Error("it did not wait")
		case <-time.After(200 * time.Millisecond):
		}
	}
	leaves := func(left chan struct{}) { // sin agotar el plazo
		t.Helper()
		select {
		case <-left:
		case <-time.After(drainGrace / 2):
			t.Fatal("nothing is left and it keeps waiting")
		}
	}

	// Una respuesta a medias.
	f, url, leave, left := serve()
	asked, release := make(chan struct{}), make(chan struct{})
	f.setTarget(behind(t, func(http.ResponseWriter, *http.Request) { close(asked); <-release }))
	code := make(chan int, 1)
	go func() {
		res, err := http.Get(url)
		if err != nil {
			code <- 0
			return
		}
		_ = res.Body.Close()
		code <- res.StatusCode
	}()
	<-asked
	leave()
	stays(left)
	close(release)
	if got := <-code; got != http.StatusOK {
		t.Errorf("answer %d", got)
	}
	leaves(left)

	// Un envío ya contestado que sigue en memoria.
	f, url, leave, left = serve()
	send(t, http.MethodPost, url, strings.NewReader("{}"))
	leave()
	stays(left)
	f.setTarget(behind(t, func(http.ResponseWriter, *http.Request) {}))
	leaves(left)
	if !f.empty() {
		t.Error("a signal was left behind")
	}
}

// Con systemd ya a cargo del puerto, un guardián que esperaba el bloqueo no se queda.
func TestLeavesThePortToSystemd(t *testing.T) {
	if _, err := os.Stat("/run/systemd/system"); err != nil {
		t.Skip("needs a system booted with systemd")
	}
	root := t.TempDir()
	b := newBench(t, root)
	b.env = append(b.env, "WSL_DISTRO_NAME=test")
	must(t, os.MkdirAll(filepath.Dir(b.exe), 0o755))
	must(t, os.WriteFile(b.exe, nil, 0o755))
	unit := filepath.Join(root, ".config", "systemd", "user", "forge.service")
	must(t, os.MkdirAll(filepath.Dir(unit), 0o755))
	must(t, os.WriteFile(unit, nil, 0o644))
	gone, _ := b.guardian(t, time.Hour)
	select {
	case err := <-gone:
		must(t, err)
	case <-time.After(10 * time.Second):
		t.Fatal("the guard stays")
	}
}

// Con el disco lleno de verdad (un tmpfs pequeño en FORGE_SMALL_DISK) los envíos
// esperan en memoria y /healthz no dice que el puerto atienda; al liberar sitio, se
// escribe todo.
func TestFullDisk(t *testing.T) {
	dir := os.Getenv("FORGE_SMALL_DISK")
	if dir == "" {
		t.Skip("FORGE_SMALL_DISK is not set")
	}
	b := newBench(t, dir)
	buildForge(t, b.exe, "1.0.0", Revision)
	b.run(t)
	waitFor(t, "receiver and daemon up", func() bool { return b.probe(t) == nil && b.daemon() != 0 })
	ballast := filepath.Join(dir, "ballast")
	f, err := os.Create(ballast)
	must(t, err)
	defer func() { _ = os.Remove(ballast) }()
	fill := func() {
		for _, size := range []int{4096, 1} {
			for err := error(nil); err == nil; {
				_, err = f.Write(make([]byte, size))
			}
		}
	}
	waitFor(t, "a full disk", func() bool {
		fill()
		b.Send(t) // cabe en el último bloque, o espera en memoria
		return errors.Is(b.probe(t), receiver.ErrNotWritable)
	})
	for range 3 {
		b.Send(t)
	}
	if err := b.probe(t); !errors.Is(err, receiver.ErrNotWritable) {
		t.Fatalf("probe = %v", err)
	}
	_ = f.Close()
	must(t, os.Remove(ballast))
	b.Stored(t)
	waitFor(t, "writable again", func() bool { return b.probe(t) == nil })
}

func TestGreeting(t *testing.T) {
	var line bytes.Buffer
	must(t, SayHello(&line)("127.0.0.1:1234"))
	var got []Hello
	g := &greeting{heard: func(h Hello) { got = append(got, h) }}
	for _, c := range line.Bytes() { // llega a trozos
		_, _ = g.Write([]byte{c})
	}
	_, _ = g.Write(line.Bytes()) // y lo de después no importa
	if len(got) != 1 || got[0] != (Hello{Addr: "127.0.0.1:1234", Guard: Revision}) {
		t.Fatalf("hello = %+v", got)
	}
	// Uno más nuevo puede decir más cosas; uno que no se entiende no rompe nada.
	for text, want := range map[string]int{`{"addr":"a","guard":"9","more":[1]}`: 1, "warning: x": 0, "{}": 0} {
		got = nil
		_, _ = (&greeting{heard: func(h Hello) { got = append(got, h) }}).Write([]byte(text + "\n"))
		if len(got) != want {
			t.Errorf("%s: %+v", text, got)
		}
	}
}

// sources es la huella del código del guardián que lleva Revision.
const sources = "51e024f728ebfa2f"

// El guardián que está en marcha solo se cambia si sube Revision, y al hacerlo cierra
// el puerto un instante.
func TestRevision(t *testing.T) {
	files := []string{"../receiver/http.go"}
	for _, dir := range []string{".", "../supervisor"} {
		found, err := filepath.Glob(filepath.Join(dir, "*.go"))
		must(t, err)
		files = append(files, found...)
	}
	h := sha256.New()
	for _, f := range files {
		if !strings.HasSuffix(f, "_test.go") {
			_, _ = h.Write(bytes.ReplaceAll([]byte(read(f)), []byte("\r\n"), []byte("\n")))
		}
	}
	if got := hex.EncodeToString(h.Sum(nil))[:16]; got != sources {
		t.Fatalf("the guard has changed: raise Revision (%s) if the running ones need it, and set sources = %q", Revision, got)
	}
}
