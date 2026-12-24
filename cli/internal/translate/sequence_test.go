package translate

import (
	"encoding/json"
	"fmt"
	"strconv"
	"testing"
	"time"
)

func itoa(n int) string { return strconv.Itoa(n) }

func TestSequence(t *testing.T) {
	type step struct {
		session string
		n       int
		at      int // segundos; si no se dice, uno más que el anterior
	}
	seq := func(session string, from, to int) []step {
		var out []step
		for n := from; n <= to; n++ {
			out = append(out, step{session: session, n: n})
		}
		return out
	}
	join := func(parts ...[]step) []step {
		var out []step
		for _, p := range parts {
			out = append(out, p...)
		}
		return out
	}
	for name, tc := range map[string]struct {
		steps []step
		want  int
	}{
		"all of them":                  {seq("a", 0, 9), 0},
		"three are lost":               {join(seq("a", 0, 3), seq("a", 7, 9)), 3},
		"two holes":                    {join(seq("a", 0, 3), seq("a", 5, 6), seq("a", 8, 9)), 2},
		"/clear opens another session": {join(seq("a", 0, 3), seq("b", 4, 9)), 0},
		"and comes back":               {join(seq("a", 0, 3), seq("b", 4, 9), seq("a", 10, 12)), 0},
		"lost while in the other":      {join(seq("a", 0, 3), seq("b", 4, 6), seq("a", 10, 12)), 3},
		"resumed in another process":   {join(seq("a", 0, 9), seq("a", 0, 5)), 0},
		"lost after resuming":          {join(seq("a", 0, 9), seq("a", 0, 2), seq("a", 5, 6)), 2},
		"resumed from inside another":  {join(seq("a", 0, 3), seq("b", 0, 7), seq("a", 8, 9)), 0},
		"two processes at once":        {join(seq("a", 0, 9), seq("b", 0, 1), seq("a", 10, 10), seq("b", 2, 3), seq("a", 11, 11)), 0},
		"one session open twice":       {join(seq("a", 0, 9), seq("a", 0, 1), seq("a", 10, 10), seq("a", 2, 3), seq("a", 11, 11)), 0},
		"sent twice":                   {[]step{{"a", 0, 1}, {"a", 1, 2}, {"a", 2, 3}, {"a", 1, 2}, {"a", 3, 4}}, 0},
		"the next one came first":      {[]step{{"a", 0, 1}, {"a", 1, 2}, {"a", 4, 5}, {"a", 2, 3}, {"a", 3, 4}, {"a", 5, 6}}, 0},
		"it does not know the start":   {seq("a", 5, 9), 0},
	} {
		var q sequence
		got, clock := 0, 0
		for _, s := range tc.steps {
			clock++
			if s.at > 0 {
				clock = s.at
			}
			at := noon.Add(time.Duration(clock) * time.Second)
			got += q.see(s.session, s.n, at, at)
			// Lo que recuerda va y vuelve de la base de datos entre pasadas.
			raw, err := json.Marshal(q)
			must(t, err)
			q = sequence{}
			must(t, json.Unmarshal(raw, &q))
		}
		if got != 0 {
			t.Errorf("%s: %d missing before giving them time", name, got)
		}
		late := noon.Add(holeGrace + time.Hour)
		if got = q.see("later", 0, late, late); got != tc.want {
			t.Errorf("%s: %d missing, want %d", name, got, tc.want)
		}
		if again := q.see("later", 1, late, late); again != 0 {
			t.Errorf("%s: counted twice", name)
		}
	}
}

func TestSequenceForgets(t *testing.T) {
	var q sequence
	for i := range 3 * maxRuns {
		q.see(fmt.Sprint("s", i), 0, noon, noon)
	}
	if len(q.Runs) != maxRuns {
		t.Fatalf("%d runs", len(q.Runs))
	}
	later := noon.Add(runLife + time.Minute)
	if q.see("new", 0, later, later); len(q.Runs) != 1 {
		t.Fatalf("%d runs a day later", len(q.Runs))
	}
}
