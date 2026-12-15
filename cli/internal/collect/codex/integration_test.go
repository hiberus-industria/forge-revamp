package codex

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/gitctx"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

func TestRunnerResumesPendingCall(t *testing.T) {
	home := t.TempDir()
	path := filepath.Join(home, ".codex", "sessions", "rollout-live.jsonl")
	put(t, path, []byte(meta+start+working+response("one")+response("two")))
	env := collect.Env{UserHome: home}
	ctx := t.Context()
	db, err := statedb.Open(ctx, filepath.Join(home, "state.db"))
	must(t, err)
	defer func() { _ = db.Close() }()
	var queued []event.UsageEvent
	run := func() {
		runner := collect.NewRunner(db, env, collect.DefaultPolicy(), slog.New(slog.NewTextHandler(io.Discard, nil)))
		runner.SetClock(func() time.Time { return time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC) })
		result, err := runner.Run(ctx, New(), "0193f2a1-7c4e-7b2a-9d3f-5e6a7b8c9d0e", func(_ context.Context, _ *sql.Tx, events []event.UsageEvent) error {
			queued = append(queued, events...)
			return nil
		})
		must(t, err)
		if result.Malformed != 0 {
			t.Fatal(result)
		}
	}
	run()
	if len(queued) != 1 || queued[0].Initiator.Value != "user" {
		t.Fatal(queued)
	}
	appendTo(t, path, strings.ReplaceAll(marker, "one", "two")+end)
	run()
	run()
	if len(queued) != 2 || queued[1].Initiator.Value != "compaction" {
		t.Fatal(queued)
	}
}

func TestDebugProjectsOnlyMetadata(t *testing.T) {
	home := t.TempDir()
	path := filepath.Join(home, "sessions", "rollout-SECRET.jsonl")
	data := meta + `{"type":"response_item","payload":{"content":["SECRET"]}}` + "\n" + start + proxySettings + working + response("one") + marker + end
	put(t, path, []byte(data))
	env, c := testEnv(home), New()
	src, err := c.Schema(t.Context(), env)
	must(t, err)
	if len(src) != 1 || src[0].Files != 1 {
		t.Fatal(src)
	}
	schema, err := json.Marshal(src)
	must(t, err)
	dir := t.TempDir()
	files, err := c.Fixtures(t.Context(), env, dir)
	must(t, err)
	if len(files) != 1 {
		t.Fatal(files)
	}
	b, err := os.ReadFile(files[0])
	must(t, err)
	for _, secret := range []string{"SECRET", "original", "private/path", `"one"`, "base_instructions", "replacement_history", "response_item"} {
		if strings.Contains(string(schema)+string(b)+filepath.Base(files[0]), secret) {
			t.Fatal("exposed", secret)
		}
	}
	events, cur := gather(t, c, testEnv(dir), collect.Cursor{})
	if len(events) != 1 || events[0].Initiator.Value != "compaction" || events[0].Provider.Raw != "vscode-proxy" {
		t.Fatal("anonymization broke linkage")
	}
	for _, fc := range cur.Files {
		if strings.Contains(string(fc.State), "SECRET") {
			t.Fatal("leaked content")
		}
	}
}

func TestInvalidRecordsAndBoundaries(t *testing.T) {
	home := t.TempDir()
	path := filepath.Join(home, "sessions", "rollout-test.jsonl")
	env, c := testEnv(home), finished()
	one := response("one")
	bad := []string{
		response(""), strings.Replace(one, "original", "other", 1),
		strings.Replace(one, `"input_tokens":10`, `"input_tokens":-1`, 1),
		strings.Replace(one, `"cached_input_tokens":3`, `"cached_input_tokens":11`, 1),
		strings.Replace(one, `"total_tokens":15`, `"reasoning_output_tokens":6`, 1),
		strings.Replace(one, `"total_tokens":15`, `"total_tokens":14`, 1),
		strings.Replace(one, `"input_tokens":10`, `"input_tokens":1.5`, 1),
	}
	put(t, path, []byte(meta+working+strings.Join(bad, "")+one+one+end+strings.ReplaceAll(response("other"), `"A"`, `"B"`)))
	b, _, err := c.Collect(t.Context(), env, collect.Cursor{}, time.Time{})
	must(t, err)
	if b.MalformedTotal() != len(bad)+1 || b.Malformed["missing_model"] != 1 || len(b.Events) != 1 {
		t.Fatal(b)
	}
	// La lectura de caché ocupa 3 de los 10 tokens. Escribir 8 más no cabe.
	overlap := strings.Replace(response("overlap"), `"total_tokens":15`, `"cache_write_input_tokens":8,"total_tokens":15`, 1)
	put(t, path, []byte(meta+proxySettings+working+overlap+one+end))
	b, _, err = c.Collect(t.Context(), env, collect.Cursor{}, time.Time{})
	must(t, err)
	if b.Malformed["invalid_tokens"] != 1 || len(b.Events) != 1 {
		t.Fatal(b)
	}
	for _, data := range []string{working + one, meta + working + strings.Replace(one, `"total_tokens":15`, `"cache_write_input_tokens":2`, 1)} {
		put(t, path, []byte(data))
		_, _, err = c.Collect(t.Context(), env, collect.Cursor{}, time.Time{})
		if !errors.Is(err, collect.ErrFormat) {
			t.Fatal("expected D104", err)
		}
	}
	put(t, path, []byte(strings.Replace(meta, `"user"`, `"guardian_review"`, 1)+working+one+end))
	events, _ := gather(t, c, env, collect.Cursor{})
	if len(events) != 0 {
		t.Fatal("included guardian review")
	}
	put(t, path, []byte(meta+start+working+one+strings.Replace(response("two"), "10:11", "11:11", 1)+end))
	b, _, err = c.Collect(t.Context(), env, collect.Cursor{}, time.Date(2026, 12, 14, 11, 0, 0, 0, time.UTC))
	must(t, err)
	if len(b.Events) != 1 || b.Events[0].Initiator.Value != "agent" {
		t.Fatal("since changed trigger")
	}
}

func TestGitContextFollowsRecreatedDirectory(t *testing.T) {
	home := t.TempDir()
	repo := filepath.Join(home, "work")
	path := filepath.Join(home, "sessions", "rollout-git.jsonl")
	env, c := testEnv(home), New()
	env.UserHome = home
	env.Git = gitctx.NewResolver(home, nil)
	cwd, err := json.Marshal(repo)
	must(t, err)
	tc := strings.Replace(working, `"/private/path"`, string(cwd), 1)
	setup := func(remote, at string) {
		put(t, filepath.Join(repo, ".git", "HEAD"), []byte("ref: refs/heads/main\n"))
		put(t, filepath.Join(repo, ".git", "config"), []byte("[remote \"origin\"]\n\turl = https://example.org/org/"+remote+".git\n"))
		put(t, filepath.Join(repo, ".git", "logs", "HEAD"), []byte("old new Test <test@example.invalid> "+at+" +0000\tcheckout: moving from main to feature\n"))
	}
	setup("first", "1700000000")
	put(t, path, []byte(meta+tc+response("one")+end))
	events, cur := gather(t, c, env, collect.Cursor{})
	first := events[0].Context
	if first.Repo == nil || *first.Repo != "example.org/org/first" || first.Branch == nil || *first.Branch != "feature" {
		t.Fatal("missing historical branch", first)
	}
	must(t, os.Rename(repo, filepath.Join(home, "moved")))
	appendTo(t, path, tc+response("two")+end)
	events, cur = gather(t, c, env, cur)
	if events[0].Context.Repo != nil || events[0].Context.Path == nil {
		t.Fatal("stale repo")
	}
	setup("new", "1900000000")
	appendTo(t, path, tc+response("three")+end)
	events, _ = gather(t, c, env, cur)
	last := events[0].Context
	if last.Repo == nil || *last.Repo != "example.org/org/new" || last.Branch != nil {
		t.Fatal("reused old worktree or inferred branch")
	}
}
