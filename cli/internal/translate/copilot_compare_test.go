package translate_test

import (
	"context"
	"database/sql"
	"math"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/copilotcli"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/translate"
)

// La misma sesión de Copilot CLI da lo mismo por su telemetría y por su base de datos:
// tokens, créditos, esfuerzo, y si fue un subagente o una compactación.
func TestCopilotMatchesItsDatabase(t *testing.T) {
	must := func(t *testing.T, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	type both struct {
		counted
		effort  any
		credits int64 // en nano AIU
	}
	of := func(e event.UsageEvent) both {
		b := both{counted: countedOf(e)}
		if e.Effort != nil && b.origin != "compaction" { // su base de datos no lo dice
			b.effort = e.Effort.Value
		}
		if e.Reported.Credits != nil {
			b.credits = int64(math.Round(*e.Reported.Credits * translate.NanoPerCredit))
		}
		return b
	}
	compared, paid := 0, 0
	for _, name := range translate.Cases(t, translate.CopilotSource) {
		t.Run(name, func(t *testing.T) {
			var got []both
			for _, e := range translate.CopilotUses(t, name) {
				got = append(got, of(e))
			}

			dir := t.TempDir()
			script, err := os.ReadFile(filepath.Join(translate.FixtureDir(), translate.CopilotSource, name, "session-store.sql"))
			must(t, err)
			db, err := sql.Open("sqlite", filepath.Join(dir, "session-store.db"))
			must(t, err)
			// Sin créditos el recolector descarta la llamada: con uno que se reconoce se comparan
			// también los tokens de las que van con una clave propia.
			_, err = db.Exec(string(script) + "; UPDATE assistant_usage_events SET total_nano_aiu = 1 WHERE total_nano_aiu IS NULL")
			must(t, err)
			must(t, db.Close())
			collector := copilotcli.New()
			collector.Version = func(context.Context, collect.Env) string { return "1.0.124" }
			env := collect.Env{UserHome: "/home/ana", Getenv: func(k string) string {
				if k == copilotcli.HomeEnv {
					return dir
				}
				return ""
			}}
			batch, _, err := collector.Collect(context.Background(), env, collect.Cursor{}, time.Time{})
			must(t, err)
			if len(batch.Malformed) > 0 {
				t.Fatalf("malformed = %v", batch.Malformed)
			}
			for _, e := range batch.Events {
				want := of(e)
				if want.credits == 1 {
					want.credits = 0
				} else {
					paid++
				}
				i := slices.Index(got, want)
				if i < 0 {
					t.Errorf("only in the database: %+v", want)
					continue
				}
				got = slices.Delete(got, i, i+1)
				compared++
			}
			if len(got) > 0 {
				t.Errorf("only in the telemetry: %+v", got)
			}
		})
	}
	if compared < 30 || paid < 10 {
		t.Errorf("only %d calls compared, %d with credits", compared, paid)
	}
}
