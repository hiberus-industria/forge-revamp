package receiver

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/charmbracelet/x/term"
	"github.com/gofrs/flock"

	"github.com/hiberus-industria/forge/cli/internal/control"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/journal"
	"github.com/hiberus-industria/forge/cli/internal/logfile"
	"github.com/hiberus-industria/forge/cli/internal/telemetry"
	"github.com/hiberus-industria/forge/cli/internal/translate/signals"
)

// ErrRestart indica que han pedido que vuelva con el binario nuevo (forge update).
// Run ya lo cerró todo, salvo el puerto si se lo dio el sistema.
var ErrRestart = errors.New("restart requested")

// Options es lo que necesita el receptor.
type Options struct {
	Home    home.Home
	Version string
	// Socket es quién tiene el puerto, y Port, el de este equipo: con Own, el que abre.
	Socket Socket
	Port   int
	Tools  []signals.Tool
	// Ready, si no es nil, recibe la dirección en la que ya atiende.
	Ready func(addr string) error
}

const (
	// signalPoll es cada cuánto mira las señales de update y uninstall.
	signalPoll = 2 * time.Second
	// minLife es lo que dura como poco un receptor que no consigue arrancar: quien
	// lo relanza lo hace al instante.
	minLife = time.Second
	// shutdownGrace es lo que se espera al salir a lo que está a medias.
	shutdownGrace = time.Second
	// lockWait es lo que espera a que el receptor anterior suelte el bloqueo.
	lockWait = time.Second
)

// Run atiende hasta que se cancela ctx o llega la señal de parada (nil) o la de
// reinicio (ErrRestart).
func Run(ctx context.Context, o Options) error {
	start := time.Now()
	r := &running{o: o}
	defer r.close()
	if err := r.open(ctx); err != nil {
		select {
		case <-ctx.Done():
		case <-time.After(minLife - time.Since(start)):
		}
		return err
	}
	return r.serve(ctx)
}

// running es un receptor y lo que tiene abierto.
type running struct {
	o       Options
	sock    net.Listener
	lock    *flock.Flock
	signals *control.Watcher
	log     *slog.Logger
	srv     *http.Server
	conns   sync.WaitGroup
	closers []func()
}

func (r *running) open(ctx context.Context) (err error) {
	o := r.o
	// Las señales anteriores al arranque no cuentan (internal/control).
	r.signals = control.NewWatcher(o.Home)
	// Solo sus carpetas, sin home.Ensure: con el disco lleno dejaría vacío lo que
	// reescribe.
	for dir, perm := range map[string]os.FileMode{o.Home.Telemetry(): 0o755, o.Home.Logs(): 0o755, o.Home.State(): 0o700} {
		if err := os.MkdirAll(dir, perm); err != nil {
			return fmt.Errorf("create %s: %w", dir, err)
		}
	}
	if o.Socket == Launchd {
		if err := redirectStderr(filepath.Join(o.Home.Logs(), "receiver-stderr.log")); err != nil {
			return err
		}
	}
	r.lock = flock.New(o.Home.ReceiverLock(), flock.SetPermissions(0o600))
	r.closers = append(r.closers, func() { _ = r.lock.Unlock() })
	lctx, cancel := context.WithTimeout(ctx, lockWait)
	defer cancel()
	if ok, err := r.lock.TryLockContext(lctx, 20*time.Millisecond); !ok {
		return fmt.Errorf("another receiver holds %s: %w", o.Home.ReceiverLock(), err)
	}
	r.openLog(ctx)
	defer func() {
		if err != nil {
			r.log.ErrorContext(ctx, "receiver cannot start", "error", err)
		}
	}()
	id, err := o.Home.EnsureID()
	if err != nil {
		return err
	}
	m, err := newMetrics()
	if err != nil {
		return err
	}
	if r.sock, err = listen(o.Socket, o.Port); err != nil {
		return err
	}
	s := &server{journal: journal.NewWriter(o.Home.Telemetry(), "receiver"), tools: o.Tools, id: id, log: r.log, m: m}
	r.srv = HTTPServer(s.handler(), r.log, &r.conns)
	return nil
}

// openLog abre el log y la telemetría propia. Si esta no se puede configurar, el
// receptor sigue sin ella: recibir es lo primero.
func (r *running) openLog(ctx context.Context) {
	file := logfile.New(r.o.Home.Logs(), "receiver")
	r.closers = append(r.closers, func() { _ = file.Close() })
	var out io.Writer = file
	if term.IsTerminal(os.Stderr.Fd()) {
		out = io.MultiWriter(file, os.Stderr)
	}
	log, flush, err := telemetry.Setup(ctx, r.o.Version, r.o.Port, out, slog.LevelInfo)
	if err != nil {
		r.log = slog.New(slog.NewTextHandler(out, nil))
		r.log.WarnContext(ctx, "own telemetry is off", "error", err)
		return
	}
	r.log = log
	r.closers = append(r.closers, func() {
		fctx, cancel := context.WithTimeout(context.Background(), shutdownGrace)
		defer cancel()
		_ = flush(fctx)
	})
}

func (r *running) serve(ctx context.Context) error {
	info := control.ReceiverInfo{PID: os.Getpid(), Version: r.o.Version, StartedAt: time.Now().UTC()}
	if err := control.WriteReceiverInfo(r.o.Home, info); err != nil {
		r.log.WarnContext(ctx, "cannot write receiver info", "error", err)
	}
	r.log.InfoContext(ctx, "receiver started", "version", r.o.Version, "home", r.o.Home.Root(), "address", r.sock.Addr().String(), "socket", string(r.o.Socket), "pid", info.PID)

	served := make(chan error, 1)
	go func() { served <- r.srv.Serve(r.sock) }()
	if r.o.Ready != nil {
		if err := r.o.Ready(r.sock.Addr().String()); err != nil {
			return fmt.Errorf("announce the receiver: %w", err)
		}
	}
	watch, stopWatch := context.WithCancel(ctx)
	defer stopWatch()
	signalled := make(chan control.Kind, 1)
	go func() {
		if k, ok := r.signals.Wait(watch.Done(), signalPoll); ok {
			signalled <- k
		}
	}()

	var got control.Kind
	select {
	case err := <-served:
		return fmt.Errorf("serve: %w", err)
	case <-ctx.Done():
	case got = <-signalled:
	}
	_ = r.sock.Close()
	if err := <-served; !errors.Is(err, net.ErrClosed) { // desde aquí no se acepta ninguna más
		r.log.WarnContext(ctx, "the port failed while stopping", "error", err)
	}
	r.finish()
	r.log.InfoContext(ctx, "receiver stopped", "signal", string(got))
	if got == control.Restart {
		return ErrRestart
	}
	return nil
}

// finish espera a las conexiones ya aceptadas; las siguientes esperan en la cola del
// puerto, que sigue abierto. No vale http.Server.Shutdown: a una recién aceptada la
// cuelga sin contestar, y la herramienta podría no repetir el envío.
func (r *running) finish() {
	done := make(chan struct{})
	go func() { r.conns.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(shutdownGrace):
	}
}

func (r *running) close() {
	for i := len(r.closers) - 1; i >= 0; i-- {
		r.closers[i]()
	}
}
