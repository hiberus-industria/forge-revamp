package fixture_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/collect/fixture"
)

func TestProjectKeepsOnlyWhitelistAndPseudonymizesIDs(t *testing.T) {
	var obj map[string]any
	_ = json.Unmarshal([]byte(`{"type":"assistant","sessionId":"abc","message":{"id":"msg_1","model":"m","usage":{"input_tokens":3},"content":[{"text":"secreto"}]},"cwd":"/home/ana/x"}`), &obj)
	r := fixture.Rules{
		Keep:   []string{"type", "message.model", "message.usage.input_tokens", "message.content"},
		Pseudo: []string{"sessionId", "message.id"},
	}
	out, _ := json.Marshal(r.Project(obj))
	s := string(out)
	for _, leak := range []string{"secreto", "/home/ana", "msg_1", `"abc"`} {
		if strings.Contains(s, leak) {
			t.Errorf("fixture leaks %q: %s", leak, s)
		}
	}
	if !strings.Contains(s, `"input_tokens":3`) || !strings.Contains(s, fixture.Pseudonym("abc")) {
		t.Errorf("fixture lost whitelisted data: %s", s)
	}
	if a, b := fixture.Pseudonym("abc"), fixture.Pseudonym("abc"); a != b || a == fixture.Pseudonym("abd") {
		t.Error("pseudonyms are not stable and distinct")
	}
}

func TestProjectKeepsEmptyIDsEmpty(t *testing.T) {
	out := fixture.Rules{Pseudo: []string{"requestId"}}.Project(map[string]any{"requestId": ""})
	if out["requestId"] != "" {
		t.Errorf("empty id became %v", out["requestId"])
	}
}
