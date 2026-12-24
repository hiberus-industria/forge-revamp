package harnesscfg

import (
	"errors"
	"fmt"
	"slices"
	"testing"
)

func TestOwnURL(t *testing.T) {
	e := Env{Port: 20001}
	for _, v := range []string{"http://127.0.0.1:47318/v1/logs", "http://127.0.0.1:47319/v1/logs", "http://127.0.0.1:20001/v1/logs"} {
		if !e.OwnURL(v, "/v1/logs") {
			t.Errorf("%s is Forge's", v)
		}
	}
	for _, v := range []string{
		"", "http://127.0.0.1:47318", "http://127.0.0.1:47318/v1/logs/", "http://127.0.0.1:47318/v1/logs?a=1", "https://127.0.0.1:47318/v1/logs",
		"http://localhost:47318/v1/logs", "http://127.0.0.1:4318/v1/logs", "http://127.0.0.1:47419/v1/logs", "http://u@127.0.0.1:47318/v1/logs", "http://127.0.0.1:047318/v1/logs", ":",
	} {
		if e.OwnURL(v, "/v1/logs") {
			t.Errorf("%s is not Forge's", v)
		}
	}
}

func TestOwnFile(t *testing.T) {
	e := Env{ForgeHome: "/srv/dev"}
	for _, v := range []string{
		"/srv/dev/telemetry/copilot-cli.jsonl", "/home/ana/forge/telemetry/copilot-cli.jsonl", `C:\Users\ana\forge\telemetry\vscode\copilot-chat.jsonl`,
	} {
		if !e.OwnFile(v) {
			t.Errorf("%s is Forge's", v)
		}
	}
	for _, v := range []string{"", "copilot-cli.jsonl", "/home/ana/myforge/telemetry/copilot-cli.jsonl", "/home/ana/forge/telemetry/mine.jsonl", "/srv/other/telemetry/copilot-cli.jsonl"} {
		if e.OwnFile(v) {
			t.Errorf("%s is not Forge's", v)
		}
	}
}

func TestOwnCommand(t *testing.T) {
	for exe, own := range map[string]bool{"/usr/bin/forge": true, `C:\a b\forge.exe`: true, "forge": true, "/usr/bin/myforge": false, "/opt/forge/run": false, "": false} {
		if OwnCommand(exe, []string{"hook", "SessionStart"}, "hook") != own {
			t.Errorf("%s: want %v", exe, own)
		}
	}
	if OwnCommand("/usr/bin/forge", []string{"statusline"}, "hook") || OwnCommand("/usr/bin/forge", nil, "hook") {
		t.Error("another command")
	}
}

func TestByHand(t *testing.T) {
	a, b, other := &ManualError{Path: "/a"}, &ManualError{Path: "/b"}, errors.New("other")
	manual, rest := ByHand(errors.Join(fmt.Errorf("claude: %w", a), fmt.Errorf("codex: %w", errors.Join(other, b)), fmt.Errorf("service: %w", other)))
	if !slices.Equal(manual, []*ManualError{a, b}) || len(rest) != 2 || !errors.Is(rest[0], other) || rest[1].Error() != "service: other" {
		t.Errorf("manual %v, rest %v", manual, rest)
	}
	if manual, rest := ByHand(nil); manual != nil || rest != nil {
		t.Errorf("nil: %v, %v", manual, rest)
	}
}
