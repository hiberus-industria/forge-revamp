package theme

import (
	"bytes"
	"testing"
	"time"
)

func TestInt(t *testing.T) {
	for n, want := range map[int64]string{0: "0", 999: "999", 1234: "1.234", 1234567: "1.234.567", -5000: "-5.000"} {
		if got := Int(n); got != want {
			t.Errorf("Int(%d) = %q, quiero %q", n, got, want)
		}
	}
}

func TestCount(t *testing.T) {
	if got := Count(1, "uso", "usos"); got != "1 uso" {
		t.Errorf("Count(1) = %q", got)
	}
	if got := Count(1234, "uso", "usos"); got != "1.234 usos" {
		t.Errorf("Count(1234) = %q", got)
	}
}

func TestAgo(t *testing.T) {
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	cases := map[time.Duration]string{
		10 * time.Second: "hace un momento", 3 * time.Minute: "hace 3 min",
		5 * time.Hour: "hace 5 h", 72 * time.Hour: "hace 3 días",
	}
	for d, want := range cases {
		if got := Ago(now.Add(-d), now); got != want {
			t.Errorf("Ago(%v) = %q, quiero %q", d, got, want)
		}
	}
}

// Fuera de un terminal (y con NO_COLOR) no sale ninguna secuencia de escape.
func TestPrintWithoutTerminalIsPlain(t *testing.T) {
	t.Setenv("NO_COLOR", "1")
	var b bytes.Buffer
	th := New(true)
	Print(&b, th.Error.Render("✗ fallo")+" "+th.Card.Render("tarjeta"))
	if bytes.Contains(b.Bytes(), []byte("\x1b[")) {
		t.Fatalf("hay secuencias ANSI: %q", b.String())
	}
	if !bytes.Contains(b.Bytes(), []byte("✗ fallo")) {
		t.Fatalf("falta el texto: %q", b.String())
	}
}
