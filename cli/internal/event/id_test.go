package event_test

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/event"
)

type idFixture struct {
	Separator string `json:"separator"`
	Vectors   []struct {
		Name    string   `json:"name"`
		Parts   []string `json:"parts"`
		EventID string   `json:"eventId"`
	} `json:"vectors"`
	Invalid []struct {
		Name  string   `json:"name"`
		Parts []string `json:"parts"`
	} `json:"invalid"`
}

func loadIDFixture(t *testing.T) idFixture {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(contractsDir, "fixtures", "event-id.json"))
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	var f idFixture
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatalf("parse fixture: %v", err)
	}
	return f
}

func TestIDVectors(t *testing.T) {
	f := loadIDFixture(t)
	if f.Separator != event.Separator {
		t.Fatalf("separator = %q, fixture says %q", event.Separator, f.Separator)
	}
	if len(f.Vectors) == 0 {
		t.Fatal("fixture has no vectors")
	}
	for _, v := range f.Vectors {
		t.Run(v.Name, func(t *testing.T) {
			got, err := event.ID(v.Parts...)
			if err != nil {
				t.Fatalf("ID(%q): %v", v.Parts, err)
			}
			if got != v.EventID {
				t.Errorf("ID(%q) = %s, want %s", v.Parts, got, v.EventID)
			}
		})
	}
}

func TestIDSeparatorIsUnambiguous(t *testing.T) {
	a, _ := event.ID("a", "bc")
	b, _ := event.ID("ab", "c")
	if a == b {
		t.Fatalf(`ID("a","bc") == ID("ab","c") = %s`, a)
	}
}

func TestIDRejectsInvalidParts(t *testing.T) {
	f := loadIDFixture(t)
	if len(f.Invalid) == 0 {
		t.Fatal("fixture has no invalid cases")
	}
	for _, v := range f.Invalid {
		t.Run(v.Name, func(t *testing.T) {
			id, err := event.ID(v.Parts...)
			if err == nil {
				t.Fatalf("ID(%q) = %s, want error", v.Parts, id)
			}
			if !errors.Is(err, event.ErrMalformedPart) && !errors.Is(err, event.ErrNoParts) {
				t.Errorf("unexpected error: %v", err)
			}
		})
	}
}
