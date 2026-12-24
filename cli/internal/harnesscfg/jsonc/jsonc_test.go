package jsonc

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/cfgtest"
)

func parse(t *testing.T, s string) *Doc {
	t.Helper()
	d, err := Parse([]byte(s))
	if err != nil {
		t.Fatalf("%v\n%s", err, s)
	}
	return d
}

func set(t *testing.T, d *Doc, value any, path ...any) {
	t.Helper()
	if err := d.Set(value, path...); err != nil {
		t.Fatal(err)
	}
}

func TestSetKeepsTheFormat(t *testing.T) {
	cases := []struct{ name, in, want string }{
		{"empty", "", "{\n  \"env\": {\n    \"A\": \"1\"\n  }\n}\n"},
		{"one line", `{"a":1}`, "{\"a\":1,\n  \"env\": {\n    \"A\": \"1\"\n  }\n}"},
		{"tabs and BOM", "\ufeff{\n\t\"a\": 1\n}\n", "\ufeff{\n\t\"a\": 1,\n\t\"env\": {\n\t\t\"A\": \"1\"\n\t}\n}\n"},
		{"crlf", "{\r\n  \"a\": 1\r\n}\r\n", "{\r\n  \"a\": 1,\r\n  \"env\": {\r\n    \"A\": \"1\"\r\n  }\r\n}\r\n"},
		{"trailing comma", "{\n  \"a\": 1, // mine\n}", "{\n  \"a\": 1, // mine\n  \"env\": {\n    \"A\": \"1\"\n  },\n}"},
		{"nested", "{\n  \"env\": {\n    \"B\": \"<&>\"\n  }\n}", "{\n  \"env\": {\n    \"B\": \"<&>\",\n    \"A\": \"1\"\n  }\n}"},
		{"block comment after the last one", "{\"a\": 1 /* x\n y */ }", "{\"a\": 1, /* x\n y */ \n  \"env\": {\n    \"A\": \"1\"\n  }\n}"},
		{"existing", "{\"env\": {\"A\": /* why */ \"0\"}}", "{\"env\": {\"A\": /* why */ \"1\"}}"},
		{"repeated, the last one counts", `{"env": {"A": "2", "A": "0"}}`, `{"env": {"A": "2", "A": "1"}}`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			d := parse(t, c.in)
			set(t, d, "1", "env", "A")
			out, err := d.Checked()
			if err != nil || string(out) != c.want {
				t.Fatalf("got %q, %v\nwant %q", out, err, c.want)
			}
			if d.Text("env", "A") != "1" {
				t.Fatal("not readable back")
			}
		})
	}
}

func TestListsGrowAndShrink(t *testing.T) {
	d := parse(t, `{"hooks": {"A": [{"x": 1}]}}`)
	set(t, d, map[string]int{"x": 2}, "hooks", "A", d.Len("hooks", "A"))
	set(t, d, "first", "hooks", "B", d.Len("hooks", "B"))
	if v, _ := d.Get("hooks"); fmt.Sprint(v) != "map[A:[map[x:1] map[x:2]] B:[first]]" {
		t.Fatalf("hooks = %v", v)
	}
	original := parse(t, `{"hooks": {"A": [{"x": 1}]}}`)
	d.Delete("hooks", "A", 1)
	d.Delete("hooks", "B", 0)
	d.Prune(original, "hooks", "B")
	if !Same(d.Bytes(), original.Bytes()) {
		t.Fatalf("got %s", d.Bytes())
	}
}

func TestSetDoesNotReplaceAnotherType(t *testing.T) {
	for _, in := range []string{`{"env": "x"}`, `{"env": null}`, `{"env": ["A"]}`} {
		if err := parse(t, in).Set("1", "env", "A"); !errors.Is(err, ErrShape) {
			t.Errorf("%s: %v", in, err)
		}
	}
	for _, in := range []string{`{`, `[]`, `"x"`, `{"a" 1}`} {
		if _, err := Parse([]byte(in)); err == nil {
			t.Errorf("%s accepted", in)
		}
	}
}

// Quitar el último deja la coma final, o su falta, como estaba.
func TestDeleteKeepsTheTrailingComma(t *testing.T) {
	for in, want := range map[string]string{
		"{\n  \"a\": 1,\n  \"b\": 2,\n}": "{\n  \"a\": 1,\n}",
		"{\n  \"a\": 1,\n  \"b\": 2\n}":  "{\n  \"a\": 1\n}",
		`{"a": 1 /* x */, "b": 2,}`:      `{"a": 1 /* x */,}`,
	} {
		d := parse(t, in)
		if d.Delete("b"); string(d.Bytes()) != want {
			t.Errorf("%q: %q, want %q", in, d.Bytes(), want)
		}
	}
}

func TestSame(t *testing.T) {
	base := "{\"a\": 1, \"b\": [1, 2] /* c */}"
	for _, s := range []string{"{\n  \"a\": 1,\n  \"b\": [1,\n 2,], /* c */\n}", "\ufeff" + base} {
		if !Same([]byte(base), []byte(s)) {
			t.Errorf("%q should be the same", s)
		}
	}
	for _, s := range []string{`{"b": [1, 2], "a": 1}`, `{"a": 1, "b": [1, 2]}`, `{"a": 1, "b": [1, 2, 3] /* c */}`, `{"a": 1.0, "b": [1, 2] /* c */}`, `{`} {
		if Same([]byte(base), []byte(s)) {
			t.Errorf("%q should differ", s)
		}
	}
}

// Poner y quitar claves de cualquier fichero deja lo mismo que había, con sus comentarios.
func TestRestoreUndoesSetInAnyFile(t *testing.T) {
	for seed := range uint64(1000) {
		r := rand.New(rand.NewPCG(seed, 1))
		strict := r.IntN(2) == 0
		in := cfgtest.JSON(r, strict, "env", "hooks", "a.b", "forge")
		original := parse(t, in)
		d := parse(t, in)
		if string(d.Bytes()) != in {
			t.Fatalf("seed %d: parsing changes the file", seed)
		}
		paths := [][]any{{"forge"}, {"env", "A"}, {"env", "B"}, {"a.b", "c"}, {"hooks", "X", 0}}
		var done [][]any
		for _, p := range paths {
			if d.Set(map[string]any{"v": 1}, p...) == nil {
				done = append(done, p)
			}
		}
		out, err := d.Checked()
		if err != nil {
			t.Fatalf("seed %d: %v\n%s\n---\n%s", seed, err, in, d.Bytes())
		}
		if strict && !json.Valid(bytes.TrimPrefix(out, utf8BOM)) {
			t.Fatalf("seed %d: not strict\n%s", seed, out)
		}
		for _, p := range done {
			d.Restore(original, p...)
		}
		if !Same(d.Bytes(), []byte(in)) {
			t.Fatalf("seed %d: not restored\n%s\n---\n%s", seed, in, d.Bytes())
		}
	}
}
