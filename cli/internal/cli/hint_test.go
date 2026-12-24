package cli

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/ctxcache"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	claudecfg "github.com/hiberus-industria/forge/cli/internal/harnesscfg/claudecode"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/translate"
)

// repoAt crea un repo git con origin y rama, sin lanzar git.
func repoAt(t *testing.T, branch string) string {
	t.Helper()
	dir := t.TempDir()
	git := filepath.Join(dir, ".git")
	if err := os.MkdirAll(git, 0o755); err != nil {
		t.Fatal(err)
	}
	files := map[string]string{
		"HEAD":   "ref: refs/heads/" + branch + "\n",
		"config": "[remote \"origin\"]\n\turl = git@github.com:hiberus/picking.git\n",
	}
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(git, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestStatuslineChainsPreviousAndAddsForge(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("previous statusline runs with sh")
	}
	ctx := context.Background()
	forge := t.TempDir()
	t.Setenv(home.DevEnv, forge)
	h := home.At(forge)
	dir := repoAt(t, "56-login")
	q := ctxcache.Query{Repo: "github.com/hiberus/picking", Branch: "56-login"}

	// La statusline de la persona, que Forge envuelve.
	person := t.TempDir()
	if err := os.Mkdir(filepath.Join(person, ".claude"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(person, ".claude", "settings.json"), []byte(`{"statusLine": {"type": "command", "command": "printf '\\033[1mmine\\033[0m\\n'"}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := (claudecfg.Tool{}).Apply(ctx, harnesscfg.Env{UserHome: person, ForgeHome: forge, GOOS: "linux", Port: 47318, Root: person}); err != nil {
		t.Fatal(err)
	}
	// Hora fija: «hoy» de la caché y el de los avisos no pueden caer en días distintos.
	at := time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC)
	prev := hintClock
	hintClock = func() time.Time { return at }
	t.Cleanup(func() { hintClock = prev })
	today := at.In(translate.Madrid).Format(time.DateOnly)
	n := "4821"
	cache := ctxcache.New(h.State())
	if err := cache.Put(ctx, q, api.MeContext{
		Today:    today,
		Target:   api.ContextTarget{Status: "resolved", ChargeCode: &api.ChargeCode{ID: "c", Number: &n, Name: "Login"}},
		TodayEUR: "11.304512",
	}); err != nil {
		t.Fatal(err)
	}

	input := `{"session_id":"s-1","cwd":"` + dir + `","workspace":{"current_dir":"` + dir + `"},` +
		`"model":{"id":"claude-opus-5-5"},"context_window":{"context_window_size":1000000,"used_percentage":78.2}}`
	out := statusline(ctx, []byte(input))
	if !strings.HasPrefix(out, "\033[1mmine\033[0m  ◆ #4821") || !strings.Contains(out, "▲ contexto 78 %") {
		t.Fatalf("statusline = %q", out)
	}
	// La clave queda pedida para el daemon y la ventana de la sesión, anotada (D173).
	if w, _ := cache.Wanted(); len(w) != 1 || w[0] != q {
		t.Fatalf("wanted = %v", w)
	}
	if _, err := os.Stat(filepath.Join(forge, "state", "claude-context", "s-1.json")); err != nil {
		t.Fatalf("window not saved: %v", err)
	}
}

func TestStatuslineWithoutPreviousIsFast(t *testing.T) {
	forge := t.TempDir()
	t.Setenv(home.DevEnv, forge)
	dir := repoAt(t, "main")
	input := []byte(`{"session_id":"s-2","cwd":"` + filepath.ToSlash(dir) + `"}`)
	ctx := context.Background()
	statusline(ctx, input) // primera: crea carpetas
	start := time.Now()
	const runs = 20
	for range runs {
		statusline(ctx, input)
	}
	if per := time.Since(start) / runs; per > 50*time.Millisecond {
		t.Fatalf("statusline takes %v (> 50 ms)", per)
	}
}

// El binario completo, como lo lanza Claude Code: < 50 ms sin red.
func TestStatuslineBinaryUnder50ms(t *testing.T) {
	if testing.Short() {
		t.Skip("builds the binary")
	}
	exe := filepath.Join(t.TempDir(), "forge")
	if out, err := exec.Command("go", "build", "-o", exe, "../../cmd/forge").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	forge := t.TempDir()
	dir := repoAt(t, "main")
	run := func() time.Duration {
		cmd := exec.Command(exe, "statusline")
		cmd.Env = append(os.Environ(), home.DevEnv+"="+forge, NoEnsureEnv+"=1")
		cmd.Stdin = strings.NewReader(`{"session_id":"s-3","cwd":"` + filepath.ToSlash(dir) + `"}`)
		start := time.Now()
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("forge statusline: %v\n%s", err, out)
		}
		return time.Since(start)
	}
	run()
	best := time.Hour
	for range 5 {
		best = min(best, run())
	}
	if best > 50*time.Millisecond {
		t.Fatalf("forge statusline takes %v (> 50 ms)", best)
	}
}
