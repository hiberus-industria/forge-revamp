package browser

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

// El lanzador debe seguir vivo después de que run vuelva: antes se mataba al
// cancelar su contexto y el navegador no llegaba a abrirse.
func TestRunLauncherOutlivesCall(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("usa sh")
	}
	done := filepath.Join(t.TempDir(), "done")
	err := run([][]string{
		{"forge-no-such-opener"},
		{"sh", "-c", `sleep 0.2 && touch "$0"`, done},
	})
	if err != nil {
		t.Fatalf("run: %v", err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(done); err == nil {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("el lanzador no terminó su trabajo: lo mataron al volver de run")
}

func TestRunNoOpener(t *testing.T) {
	if err := run([][]string{{"forge-no-such-opener"}}); err == nil {
		t.Fatal("se esperaba error sin lanzador disponible")
	}
}
