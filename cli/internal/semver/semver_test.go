package semver

import "testing"

func TestCompare(t *testing.T) {
	cases := []struct {
		a, b string
		cmp  int
		ok   bool
	}{
		{"2.1.340", "2.1.340", 0, true},
		{"v1.0.124", "1.0.99", 1, true},
		{"2.5.0-beta.1", "2.5.0", 0, true},
		{"2.1", "2.1.1", -1, true},
		{"dev", "1.0.0", 0, false},
		{"1.0.0", "", 0, false},
	}
	for _, c := range cases {
		if cmp, ok := Compare(c.a, c.b); cmp != c.cmp || ok != c.ok {
			t.Errorf("Compare(%q, %q) = %d, %v; want %d, %v", c.a, c.b, cmp, ok, c.cmp, c.ok)
		}
	}
}
