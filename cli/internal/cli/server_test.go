package cli

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/config"
	"github.com/hiberus-industria/forge/cli/internal/control"
	"github.com/hiberus-industria/forge/cli/internal/credentials"
	"github.com/hiberus-industria/forge/cli/internal/device"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func TestKeepServer(t *testing.T) {
	const a, b = "https://a.example.com", "https://b.example.com"
	h := home.At(t.TempDir())
	must(t, h.Ensure())
	original, err := os.ReadFile(h.Config())
	must(t, err)
	must(t, control.WriteDaemonInfo(h, control.DaemonInfo{PID: 1, Version: "1.0.0", Server: a}))
	signals := control.NewWatcher(h)
	restarted := func() bool { k, ok := signals.Check(); return ok && k == control.Restart }

	// Sin FORGE_SERVER_URL no se escribe nada, y el daemon ya usa ese servidor.
	t.Setenv(config.ServerURLEnv, "")
	must(t, keepServer(local{home: h, server: a}))
	if got, _ := os.ReadFile(h.Config()); string(got) != string(original) || restarted() {
		t.Fatalf("cambió algo (reinicio %v):\n%s", restarted(), got)
	}

	t.Setenv(config.ServerURLEnv, b+"/")
	must(t, keepServer(local{home: h, server: b}))
	c, err := config.Load(h.Config())
	must(t, err)
	if c.ServerURL != b || !restarted() {
		t.Fatalf("server_url = %q, reinicio %v", c.ServerURL, restarted())
	}

	// Reinstalar sin FORGE_URL: se conserva el elegido.
	t.Setenv(config.ServerURLEnv, "")
	if got := c.ResolveServerURL(); got != b {
		t.Fatalf("servidor = %q", got)
	}

	// server_url editado a mano: el daemon en marcha también se reinicia.
	must(t, control.WriteDaemonInfo(h, control.DaemonInfo{PID: 1, Version: "1.0.0", Server: a}))
	signals = control.NewWatcher(h)
	must(t, keepServer(local{home: h, cfg: c, server: b}))
	if !restarted() {
		t.Fatal("el daemon sigue con el servidor anterior")
	}
}

// tokenServer apunta con qué tokens le llaman.
type tokenServer struct {
	*httptest.Server
	mu   sync.Mutex
	seen map[string]int
	// channels es lo que contesta a esa lista, y uses, las herramientas de los usos que recibe.
	channels []api.Channel
	uses     []string
}

func newTokenServer(t *testing.T) *tokenServer {
	t.Helper()
	s := &tokenServer{seen: map[string]int{}}
	s.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if tok := r.Header.Get("Authorization"); tok != "" {
			s.mu.Lock()
			s.seen[strings.TrimPrefix(tok, "Bearer ")]++
			s.mu.Unlock()
		}
		w.Header().Set("Content-Type", "application/json")
		s.mu.Lock()
		defer s.mu.Unlock()
		switch r.URL.Path {
		case "/v1/ingest/channels":
			_ = json.NewEncoder(w).Encode(map[string]any{"items": s.channels})
		case "/v1/ingest/events":
			var batch struct {
				Events []struct{ Tool struct{ Kind string } }
			}
			z, err := gzip.NewReader(r.Body)
			if err == nil {
				err = json.NewDecoder(z).Decode(&batch)
			}
			if err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			for _, e := range batch.Events {
				s.uses = append(s.uses, e.Tool.Kind)
			}
			_ = json.NewEncoder(w).Encode(api.IngestResult{Accepted: len(batch.Events), Rejected: []api.RejectedEvent{}})
		default:
			_, _ = fmt.Fprint(w, `{}`)
		}
	}))
	t.Cleanup(s.Close)
	return s
}

// received son las herramientas de los usos recibidos.
func (s *tokenServer) received() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return strings.Join(s.uses, " ")
}

func (s *tokenServer) count(token string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.seen[token]
}

// Aceptación de P5.2d con el binario real: con el daemon en marcha, cambiar de
// servidor hace que envíe al nuevo sin reiniciar nada, y ningún servidor recibe
// el token del otro, tampoco entre el login y el reinicio.
func TestRunningDaemonMovesToTheNewServer(t *testing.T) {
	if testing.Short() {
		t.Skip("builds a binary")
	}
	if runtime.GOOS == "windows" {
		t.Skip("the supervisor restarts the daemon on Windows")
	}
	ctx := context.Background()
	dir := t.TempDir()
	exe := filepath.Join(dir, "forge")
	if out, err := exec.Command("go", "build", "-o", exe, "github.com/hiberus-industria/forge/cli/cmd/forge").CombinedOutput(); err != nil {
		t.Fatalf("go build: %v\n%s", err, out)
	}
	a, b := newTokenServer(t), newTokenServer(t)
	h := home.At(filepath.Join(dir, "forge-home"))
	must(t, h.Ensure())
	must(t, config.SaveServerURL(h.Config(), a.URL))
	db, err := statedb.Open(ctx, h.StateDB())
	must(t, err)
	defer func() { _ = db.Close() }()
	// Lo que deja guardado forge login (internal/login).
	login := func(server, token string) {
		t.Helper()
		must(t, credentials.NewStore(h.Credentials(), h.CredentialsLock()).Save(credentials.Credentials{
			ServerURL: server, AccessToken: token, Expiry: time.Now().Add(time.Hour)}))
		must(t, device.Save(ctx, db, device.Registration{ID: "dev-" + token, Server: server}))
	}
	login(a.URL, "token-a")

	daemon := exec.Command(exe, "daemon", "--interval=200ms")
	// HOME propio: el daemon no debe leer el uso de quien lanza los tests.
	daemon.Env = append(os.Environ(), home.DevEnv+"="+h.Root(), config.ServerURLEnv+"=", "HOME="+dir,
		"CLAUDE_CONFIG_DIR=", "XDG_DATA_HOME=", "XDG_CONFIG_HOME=", "OTEL_EXPORTER_OTLP_ENDPOINT=")
	must(t, daemon.Start())
	t.Cleanup(func() { _ = daemon.Process.Kill(); _ = daemon.Wait() })
	eventually(t, h, "el daemon no llama al primer servidor", func() bool { return a.count("token-a") > 0 })

	login(b.URL, "token-b")
	time.Sleep(time.Second) // varias pasadas con la sesión nueva y el servidor anterior
	t.Setenv(config.ServerURLEnv, b.URL)
	must(t, keepServer(local{home: h, server: b.URL}))
	eventually(t, h, "el daemon no llama al servidor nuevo", func() bool { return b.count("token-b") > 0 })

	if n := a.count("token-b"); n != 0 {
		t.Errorf("el servidor anterior recibió %d veces el token del nuevo", n)
	}
	if n := b.count("token-a"); n != 0 {
		t.Errorf("el servidor nuevo recibió %d veces el token del anterior", n)
	}
	info, ok, err := control.ReadDaemonInfo(h)
	if running, _ := service.Held(h.DaemonLock()); err != nil || !ok || !running || info.Server != b.URL || info.PID != daemon.Process.Pid {
		t.Errorf("daemon = %+v (en marcha %v), %v", info, running, err)
	}
}

func eventually(t *testing.T, h home.Home, problem string, ok func() bool) {
	t.Helper()
	for deadline := time.Now().Add(20 * time.Second); !ok(); time.Sleep(50 * time.Millisecond) {
		if time.Now().After(deadline) {
			logs, _ := filepath.Glob(filepath.Join(h.Logs(), "*"))
			var b strings.Builder
			for _, l := range logs {
				raw, _ := os.ReadFile(l)
				b.Write(raw)
			}
			t.Fatalf("%s\n%s", problem, b.String())
		}
	}
}
