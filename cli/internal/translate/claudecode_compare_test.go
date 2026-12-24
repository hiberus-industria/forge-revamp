package translate_test

import (
	"context"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/claudecode"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/translate"
)

// counted es lo que se compara de un uso: lo que las dos formas de leerlo saben igual.
type counted struct {
	model  string
	tokens event.Tokens
	speed  event.UsageEventSpeed
	origin string
}

func countedOf(e event.UsageEvent) counted {
	c := counted{model: e.Model.Raw, tokens: e.Tokens, speed: e.Speed, origin: "agent"}
	c.tokens.Output, c.tokens.Reasoning = e.Tokens.Output+e.Tokens.Reasoning, 0
	if e.Initiator != nil && (e.Initiator.Value == "subagent" || e.Initiator.Value == "compaction") {
		c.origin = e.Initiator.Value.(string)
	}
	return c
}

// La misma sesión da lo mismo por su telemetría y por sus transcripts, salvo lo que nunca
// llegó a ellos.
func TestClaudeMatchesItsTranscripts(t *testing.T) {
	compared := 0
	for _, name := range translate.Cases(t, claudecode.Kind) {
		t.Run(name, func(t *testing.T) {
			var got []counted
			for _, e := range translate.ClaudeUses(t, name) {
				got = append(got, countedOf(e))
			}

			dir, err := filepath.Abs(filepath.Join(translate.FixtureDir(), claudecode.Kind, name, "transcripts"))
			if err != nil {
				t.Fatal(err)
			}
			env := collect.Env{UserHome: "/home/ana", Getenv: func(k string) string {
				if k == claudecode.ConfigDirEnv {
					return dir
				}
				return ""
			}}
			batch, _, err := claudecode.New().Collect(context.Background(), env, collect.Cursor{}, time.Time{})
			if err != nil {
				t.Fatal(err)
			}
			for _, e := range batch.Events {
				i := slices.Index(got, countedOf(e))
				if i < 0 {
					t.Errorf("only in the transcripts: %+v", countedOf(e))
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
	if compared < 30 {
		t.Errorf("only %d calls compared", compared)
	}
}
