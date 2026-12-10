package textfile

import "testing"

func TestBlocks(t *testing.T) {
	m := ShellMarkers
	block := m.Start + "\necho forge\n" + m.End + "\n"
	cases := []struct {
		name, in, with, without string
	}{
		{"empty", "", block, ""},
		{"no trailing newline", "a=1", "a=1\n" + block, "a=1"},
		{"replaces", "a=1\n" + m.Start + "\nold\n" + m.End + "\nb=2\n", "a=1\n" + block + "b=2\n", "a=1\nb=2\n"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := m.WithBlock([]byte(c.in), block)
			if err != nil || string(got) != c.with {
				t.Fatalf("WithBlock = %q, %v; want %q", got, err, c.with)
			}
			got, err = m.WithoutBlock([]byte(c.in))
			if err != nil || string(got) != c.without {
				t.Fatalf("WithoutBlock = %q, %v; want %q", got, err, c.without)
			}
		})
	}
	if _, err := m.WithoutBlock([]byte(m.Start + "\nx\n")); err == nil {
		t.Fatal("unpaired marker must be an error")
	}
}
