package translate

import (
	"testing"
	"time"
)

func TestParseSince(t *testing.T) {
	got, err := ParseSince("2026-12-01")
	must(t, err)
	if want := time.Date(2026, 11, 30, 23, 0, 0, 0, time.UTC); !got.Equal(want) {
		t.Fatalf("date = %v, want start of day in Madrid (%v)", got, want)
	}
	if _, err := ParseSince("01/12/2026"); err == nil {
		t.Fatal("accepted a non ISO date")
	}
	if m := MonthStart(time.Date(2026, 11, 30, 23, 30, 0, 0, time.UTC)); m.Month() != time.December {
		t.Fatalf("month start in Madrid: %v", m)
	}
}
