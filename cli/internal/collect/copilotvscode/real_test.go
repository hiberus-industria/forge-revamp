package copilotvscode_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/copilotvscode"
	"github.com/hiberus-industria/forge/cli/internal/gitctx"
	"github.com/hiberus-industria/forge/cli/internal/translate"
)

// TestRealFile pasa el recolector por un fichero OTEL real de este equipo
// (FORGE_TEST_REAL_VSCODE=<ruta>), con las carpetas workspaceStorage reales.
// Solo imprime recuentos, ids opacos y metadatos.
func TestRealFile(t *testing.T) {
	src := os.Getenv("FORGE_TEST_REAL_VSCODE")
	if src == "" {
		t.Skip("FORGE_TEST_REAL_VSCODE not set")
	}
	raw, err := os.ReadFile(src)
	if err != nil {
		t.Fatal(err)
	}
	forge := t.TempDir()
	dst := copilotvscode.File(forge)
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dst, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	home, _ := os.UserHomeDir()
	env := collect.Env{UserHome: home, ForgeHome: forge, GOOS: runtime.GOOS, Getenv: os.Getenv,
		Git: gitctx.NewResolver(home, gitctx.NewSSHResolver().Resolve)}
	c := copilotvscode.New()
	t.Logf("detect: %+v", c.Detect(env))
	since := time.Now().AddDate(0, -1, 0)
	b, cur, err := c.Collect(context.Background(), env, collect.Cursor{}, since)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("read=%d events=%d malformed=%v", b.Read, len(b.Events), b.Malformed)
	for _, e := range b.Events {
		now := time.Now()
		e.DeviceID = "0193f2a1-7c4e-7b2a-9d3f-5e6a7b8c9d0e"
		reason := translate.Check(&e, now, time.Hour)
		j, _ := json.Marshal(e)
		t.Logf("check=%q %s", reason, j)
	}
	fc := cur.File(dst)
	t.Logf("cursor offset=%d size=%d state=%s", fc.Offset, fc.Size, fc.State)
	b2, _, err := c.Collect(context.Background(), env, cur, since)
	if err != nil || len(b2.Events) != 0 || b2.Read != 0 {
		t.Fatalf("second pass re-read: %+v %v", b2, err)
	}
}
