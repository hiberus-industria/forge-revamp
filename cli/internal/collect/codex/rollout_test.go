package codex

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/klauspost/compress/zstd"
)

const (
	meta    = `{"type":"session_meta","payload":{"id":"original","model_provider":"openai","thread_source":"user","base_instructions":{"text":"SECRET"}}}` + "\n"
	start   = `{"type":"event_msg","payload":{"type":"task_started","turn_id":"A","turn_attribution":{"turn_trigger":"edit_user_message"}}}` + "\n"
	working = `{"type":"turn_context","payload":{"turn_id":"A","cwd":"/private/path","model":"test","effort":"high"}}` + "\n"
	marker  = `{"type":"compacted","payload":{"compaction_response_id":"one","latest_token_usage_record":{"response_id":"one"},"replacement_history":["SECRET"]}}` + "\n"
	end     = `{"type":"event_msg","payload":{"type":"task_complete","turn_id":"A"}}` + "\n"
)

func response(id string) string {
	return `{"type":"token_usage_record","timestamp":"2026-12-14T10:11:12Z","payload":{"response_id":"` + id + `","thread_id":"original","turn_id":"A","usage":{"input_tokens":10,"cached_input_tokens":3,"output_tokens":5,"total_tokens":15}}}` + "\n"
}

func appendTo(t *testing.T, path, data string) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	must(t, err)
	_, err = f.WriteString(data)
	must(t, err)
	must(t, f.Close())
}

func TestPendingAcrossReads(t *testing.T) {
	home := t.TempDir()
	path := filepath.Join(home, "sessions", "2026", "rollout-live.jsonl")
	put(t, path, []byte(meta+start+strings.TrimSuffix(response("one"), "\n")))
	c, env := New(), testEnv(home)
	events, cur := gather(t, c, env, collect.Cursor{})
	if len(events) != 0 || cur.Files[path].Offset != int64(len(meta+start)) {
		t.Fatal("advanced past partial line")
	}
	for _, extra := range []string{"\n", "", marker, ""} {
		appendTo(t, path, extra)
		events, cur = gather(t, c, env, cur)
		if len(events) != 0 {
			t.Fatal("premature emission")
		}
	}
	appendTo(t, path, working)
	events, cur = gather(t, c, env, cur)
	if len(events) != 1 || events[0].Initiator.Value != "compaction" || events[0].Model.Raw != "test" {
		t.Fatal(events)
	}
	appendTo(t, path, response("two")+response("three"))
	events, cur = gather(t, c, env, cur)
	if len(events) != 1 || events[0].Initiator.Value != "user" {
		t.Fatal(events)
	}
	archived := filepath.Join(home, "archived_sessions", filepath.Base(path))
	must(t, os.MkdirAll(filepath.Dir(archived), 0o700))
	must(t, os.Rename(path, archived))
	appendTo(t, archived, strings.Replace(end, "task_complete", "turn_aborted", 1))
	events, cur = gather(t, c, env, cur)
	if len(events) != 1 || events[0].Initiator.Value != "agent" || len(cur.Files) != 1 {
		t.Fatal(events)
	}
	events, _ = gather(t, c, env, cur)
	if len(events) != 0 {
		t.Fatal("archive duplicated usage")
	}
}

const proxySettings = `{"type":"event_msg","payload":{"type":"thread_settings_applied","thread_id":"original","thread_settings":{"model_provider_id":"vscode-proxy","instructions":"SECRET"}}}` + "\n"

func TestSettingsAcrossTurnsAndReads(t *testing.T) {
	home := t.TempDir()
	path := filepath.Join(home, "sessions", "rollout-switch.jsonl")
	put(t, path, []byte(meta))
	c, env := New(), testEnv(home)
	cur := collect.Cursor{}
	var ids []string
	for _, step := range []struct {
		id, model, effort, provider, nextSettings string
	}{
		{"A", "test", "low", "openai", ""},
		{"B", "test", "medium", "openai", proxySettings},
		{"C", "other", "low", "vscode-proxy", strings.Replace(proxySettings, "vscode-proxy", "openai", 1)},
		{"D", "other", "low", "openai", ""},
	} {
		// El cambio ya está en disco pero la llamada anterior aún no se ha emitido.
		contextLine := strings.NewReplacer("test", step.model, "high", step.effort).Replace(working)
		turn := strings.NewReplacer(`"A"`, `"`+step.id+`"`)
		usage := response("call-" + step.id)
		if step.provider == "vscode-proxy" {
			usage = strings.Replace(usage, `"total_tokens":15`, `"cache_write_input_tokens":7,"total_tokens":15`, 1)
		}
		appendTo(t, path, turn.Replace(start+contextLine+usage)+step.nextSettings)
		events, saved := gather(t, c, env, cur)
		if len(events) != 0 {
			t.Fatal("premature emission")
		}
		appendTo(t, path, turn.Replace(end)+strings.Replace(proxySettings, "original", "ancestor", 1))
		events, cur = gather(t, c, env, saved)
		if len(events) != 1 || events[0].Provider.Raw != step.provider || events[0].Model.Raw != step.model ||
			events[0].Effort == nil || events[0].Effort.Value != step.effort {
			t.Fatalf("turn %s: %+v", step.id, events)
		}
		if tk := events[0].Tokens; step.provider == "vscode-proxy" && (tk.Input != 0 || tk.CacheRead != 3 || tk.CacheWrite5M != 7) {
			t.Fatalf("cache breakdown after provider change: %+v", tk)
		}
		ids = append(ids, events[0].EventID)
	}
	replayed, _ := gather(t, c, env, collect.Cursor{})
	if len(replayed) != len(ids) {
		t.Fatal("lost calls on replay")
	}
	for i, e := range replayed {
		if e.EventID != ids[i] || (e.Provider.Raw == "vscode-proxy") != (i == 2) {
			t.Fatal("replay changed identity or channel")
		}
	}
}

func TestWriterCanAppendArchiveAndReplace(t *testing.T) {
	home := t.TempDir()
	path := filepath.Join(home, "rollout-live.jsonl")
	moved := filepath.Join(home, "rollout-archive.jsonl")
	put(t, path, []byte(meta))
	r, err := openRollout(path)
	must(t, err)
	defer r.close()
	old, err := r.cursor(collect.FileCursor{})
	must(t, err)
	appendTo(t, path, working)
	must(t, os.Rename(path, moved))
	put(t, path, []byte(meta+start+working))
	n := 0
	offset, err := r.read(t.Context(), 0, func([]byte) error { n++; return nil })
	must(t, err)
	if n != 1 || offset != int64(len(meta)) {
		t.Fatal("read beyond snapshot")
	}
	old.Offset = offset
	old.State = json.RawMessage(`{"old":true}`)
	fresh, err := openRollout(path)
	must(t, err)
	defer fresh.close()
	next, err := fresh.cursor(old)
	must(t, err)
	if next.ID == old.ID || next.Offset != 0 || next.State != nil {
		t.Fatal("replacement reused cursor")
	}
	must(t, os.Truncate(path, 1))
	_, err = fresh.read(t.Context(), 0, func([]byte) error { return nil })
	if err == nil {
		t.Fatal("accepted truncated snapshot")
	}
}

func TestCompressedArchive(t *testing.T) {
	home := t.TempDir()
	env, c := testEnv(home), New()
	path := filepath.Join(home, "archived_sessions", "rollout-z.jsonl.zst")
	enc, err := zstd.NewWriter(nil, zstd.WithEncoderConcurrency(1))
	must(t, err)
	defer func() { _ = enc.Close() }()
	data := enc.EncodeAll([]byte(meta+working+response("one")+end), nil)
	put(t, path, data)
	events, cur := gather(t, c, env, collect.Cursor{})
	if len(events) != 1 || cur.Files[path].Offset != int64(len(data)) {
		t.Fatal("compressed position")
	}
	again, _ := gather(t, c, env, cur)
	if len(again) != 0 {
		t.Fatal("duplicate compressed")
	}
	put(t, filepath.Join(home, "sessions", "rollout-other.jsonl"), []byte(meta+working+response("two")+end))
	for _, broken := range [][]byte{data[:len(data)-1], enc.EncodeAll([]byte(meta+working+"{"), nil)} {
		put(t, path, broken)
		batch, next, err := c.Collect(t.Context(), env, cur, time.Time{})
		if err == nil || errors.Is(err, collect.ErrFormat) || len(batch.Events) != 0 || !reflect.DeepEqual(next, cur) {
			t.Fatal("committed incomplete archive", err)
		}
	}
	put(t, path, data)
	events, _ = gather(t, c, env, collect.Cursor{})
	if len(events) != 2 || events[1].EventID == events[0].EventID {
		t.Fatal("retry lost events")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	_, _, err = c.Collect(ctx, env, cur, time.Time{})
	if !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}
