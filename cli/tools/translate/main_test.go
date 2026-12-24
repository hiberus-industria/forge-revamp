package main

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
)

// Una llamada con una clave propia sale en cuanto deja de esperar su carpeta, aunque Forge
// no la registraría.
func TestRun(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "telemetry"), 0o755); err != nil {
		t.Fatal(err)
	}
	line := fmt.Sprintf(`{"traceId":"aa","spanId":"01","name":"chat m","startTime":[%[1]d,0],"endTime":[%[1]d,5000000],"attributes":{"gen_ai.operation.name":"chat",`+
		`"gen_ai.conversation.id":"c","gen_ai.provider.name":"openai","gen_ai.request.model":"m","gen_ai.usage.input_tokens":10,"gen_ai.usage.output_tokens":2}}`+"\n", time.Now().Unix())
	file := filepath.Join(dir, "telemetry", harnesscfg.CopilotCLIFile)
	if err := os.WriteFile(file, []byte(line), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		args  []string
		uses  int
		empty bool
	}{{[]string{dir, "0s", "1h"}, 0, false}, {[]string{dir, "25h", "1h"}, 1, false}, {[]string{dir, "0s", "0s"}, 1, true}} {
		var out bytes.Buffer
		if err := run(tc.args, &out); err != nil {
			t.Fatal(err)
		}
		if n := strings.Count(out.String(), "\n"); n != tc.uses || n > 0 && !strings.Contains(out.String(), `"raw":"openai"`) {
			t.Errorf("%v: %s", tc.args[1:], out.String())
		}
		if info, err := os.Stat(file); err != nil || (info.Size() == 0) != tc.empty {
			t.Errorf("%v: %+v, %v", tc.args[1:], info, err)
		}
	}
	for _, args := range [][]string{nil, {dir, "1h"}, {dir, "mañana", "1h"}, {dir, "1h", "x"}} {
		if err := run(args, &bytes.Buffer{}); err == nil {
			t.Errorf("%v: no error", args)
		}
	}
}
