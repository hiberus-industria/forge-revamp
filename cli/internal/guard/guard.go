// Package guard es el guardián del puerto de telemetría donde el sistema no puede
// guardarlo: Windows (forge-daemon.exe) y WSL sin systemd (forge guard). Tiene el
// puerto abierto, lanza el receptor y el daemon y los relanza si caen
// (12 § El puerto no se cierra nunca).
//
// Al actualizar Forge el guardián sigue siendo el de antes, para no cerrar el
// puerto: solo se renueva si cambia Revision. Cuanto menos haga, menos motivos tiene
// para caerse.
package guard

import (
	"context"
	"fmt"
	"log/slog"
	"net"
	"os"
	"os/exec"
	"strconv"
	"sync"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/control"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/receiver"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/supervisor"
)

// Revision es la del guardián, aparte de la versión de Forge. Se sube a mano cuando
// un cambio del guardián tiene que llegar a los que ya están en marcha: renovarlos
// cierra el puerto un instante (TestRevision). Es var solo para que las pruebas
// compilen un Forge con otra (-ldflags -X).
var Revision = "1"

// Los plazos son var solo para las pruebas.
var (
	// renewAfter es el rato sin envíos tras el que el guardián se puede renovar.
	renewAfter = 10 * time.Minute
	// renewPoll es cada cuánto mira si puede.
	renewPoll = time.Minute
	// stopPoll es cada cuánto mira la señal de parada.
	stopPoll = 2 * time.Second
	// drainGrace es lo que espera, con el puerto ya cerrado, a contestar y a entregar lo
	// que entró en el último momento.
	drainGrace = time.Second
)

// Las esperas para volver a abrir un puerto ocupado: poco al principio, por si es el
// guardián anterior, que se está yendo.
const listenFirst, listenLast = 100 * time.Millisecond, 2 * time.Second

// options es lo que necesita un guardián.
type options struct {
	home home.Home
	// forge es la ruta del binario forge, que lanza como receptor y como daemon.
	forge string
	// port se mira en cada intento de abrirlo: con el puerto ocupado, en WSL se elige otro.
	port func() (int, error)
	log  *slog.Logger
}

// run guarda el puerto hasta que se cancela ctx o llega la señal de parada (false), o
// hasta que hay que dejar el sitio a un guardián nuevo (true). En ese caso el daemon
// sigue en marcha.
func run(ctx context.Context, o options) (renew bool) {
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	signals := control.NewWatcher(o.home)
	go func() {
		for !stopRequested(signals) {
			select {
			case <-ctx.Done():
				return
			case <-time.After(stopPoll):
			}
		}
		stop()
	}()

	f := newForwarder()
	outdated := make(chan string, 1)
	hello := func(h Hello) {
		f.setTarget(h.Addr)
		if h.Guard != Revision {
			select {
			case outdated <- h.Guard:
			default: // ya se sabe
			}
		}
	}
	// El receptor sale con el guardián. El daemon, solo si se para Forge: no con un
	// guardián que deja el sitio a otro.
	portCtx, leave := context.WithCancel(ctx)
	defer leave()
	daemonCtx, stopDaemon := context.WithCancel(context.WithoutCancel(ctx))
	keepDaemon := context.AfterFunc(ctx, stopDaemon)
	var receiverDone, daemonDone, portDone sync.WaitGroup
	receiverDone.Go(func() { supervisor.Keep(portCtx, o.home, o.receiver(f, hello), o.log) })
	daemonDone.Go(func() { supervisor.Keep(daemonCtx, o.home, o.daemon(), o.log) })
	closePort, closing := context.WithCancel(portCtx)
	defer closing()
	portDone.Go(func() { o.serve(closePort, f) })

	renew = waitRenewal(ctx, f, outdated, o.log)
	closing()
	portDone.Wait() // con el receptor aún en marcha, si solo se renueva
	leave()
	receiverDone.Wait()
	if renew && keepDaemon() { // si no lo conserva, acaba de llegar la señal de parada
		return true
	}
	daemonDone.Wait()
	return false
}

func stopRequested(w *control.Watcher) bool {
	k, ok := w.Check()
	return ok && k == control.Stop
}

// waitRenewal espera a que un receptor traiga otra revisión del guardián y, después, a
// un rato sin envíos. false si antes se cancela ctx.
func waitRenewal(ctx context.Context, f *forwarder, outdated <-chan string, log *slog.Logger) bool {
	select {
	case <-ctx.Done():
		return false
	case revision := <-outdated:
		log.InfoContext(ctx, "a new guard is installed, waiting for a quiet moment", "running", Revision, "installed", revision)
	}
	t := time.NewTicker(renewPoll)
	defer t.Stop()
	for !f.quiet(renewAfter) {
		select {
		case <-ctx.Done():
			return false
		case <-t.C:
		}
	}
	return true
}

// serve tiene el puerto abierto hasta que se cancela ctx, y entonces contesta a lo que
// ya había aceptado y lo entrega. Si está ocupado, insiste.
func (o options) serve(ctx context.Context, f *forwarder) {
	var open sync.WaitGroup
	srv := receiver.HTTPServer(f, o.log, &open)
	last := ""
	for wait := listenFirst; ; wait = min(wait*2, listenLast) {
		l, err := o.listen()
		if err == nil {
			o.log.InfoContext(ctx, "port open", "address", l.Addr().String())
			unwatch := context.AfterFunc(ctx, func() { _ = l.Close() })
			err = srv.Serve(l)
			unwatch()
		}
		if ctx.Err() != nil {
			end := time.Now().Add(drainGrace)
			answered := make(chan struct{})
			go func() { open.Wait(); close(answered) }()
			select {
			case <-answered:
			case <-time.After(drainGrace):
			}
			for !f.empty() && time.Now().Before(end) {
				time.Sleep(retryFirst)
			}
			return
		}
		if err.Error() != last { // una vez, no en cada intento
			o.log.ErrorContext(ctx, "cannot hold the port", "error", err)
			last = err.Error()
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}

func (o options) listen() (net.Listener, error) {
	port, err := o.port()
	if err != nil {
		return nil, err
	}
	l, err := net.Listen("tcp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	if err != nil {
		return nil, fmt.Errorf("listen: %w", err)
	}
	return l, nil
}

// receiver es «forge receiver»: vuelve al instante, o tras 1 s si no llega a durarlo.
func (o options) receiver(f *forwarder, hello func(Hello)) supervisor.Child {
	return supervisor.Child{
		Name:   "receiver",
		Policy: supervisor.Policy{Healthy: time.Second, Min: time.Second, Max: time.Second},
		Start: func() (supervisor.Process, error) {
			cmd := exec.Command(o.forge, "receiver", "--socket", string(receiver.Guard))
			cmd.Stdout = &greeting{heard: hello}
			// Abierta mientras viva el guardián: al cerrarse, el receptor sale.
			stdin, err := cmd.StdinPipe()
			if err != nil {
				return supervisor.Process{}, fmt.Errorf("prepare the receiver: %w", err)
			}
			p, err := launch(cmd)
			if err != nil {
				return p, err
			}
			wait := p.Wait
			p.Wait = func() error {
				err := wait()
				f.setTarget("")
				return err
			}
			p.Stop = func() { _ = stdin.Close() }
			return p, nil
		},
	}
}

// daemon es «forge daemon»: 1 s → 5 min. Con guardián no se para por falta de uso.
func (o options) daemon() supervisor.Child {
	return supervisor.Child{
		Name:   "daemon",
		Policy: supervisor.Policy{Healthy: time.Minute, Again: time.Second, Min: time.Second, Max: 5 * time.Minute},
		Start:  func() (supervisor.Process, error) { return launch(exec.Command(o.forge, "daemon", "--idle-exit=0")) },
		// Al morir un guardián, su daemon sigue en marcha: el nuevo espera a que termine.
		Busy: func() bool {
			held, err := service.Held(o.home.DaemonLock())
			return err == nil && held
		},
	}
}

// launch arranca cmd. No muere con el guardián: matar a este no para el daemon.
func launch(cmd *exec.Cmd) (supervisor.Process, error) {
	hide(cmd)
	if err := cmd.Start(); err != nil {
		return supervisor.Process{}, fmt.Errorf("start %s: %w", cmd.Args[1], err)
	}
	return supervisor.Process{
		Wait: cmd.Wait,
		// En Windows no se puede: sale con la señal de parada, o se le mata.
		Stop: func() { _ = cmd.Process.Signal(os.Interrupt) },
		Kill: func() { _ = cmd.Process.Kill() },
	}, nil
}
