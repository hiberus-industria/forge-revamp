package translate

import (
	"fmt"
	"time"
	_ "time/tzdata" // Europe/Madrid también en equipos sin base de zonas (Windows)
)

// Madrid es la zona del «día» de Forge (AGENTS.md § Convenciones).
var Madrid = func() *time.Location {
	l, err := time.LoadLocation("Europe/Madrid")
	if err != nil {
		panic(fmt.Sprintf("embedded tzdata without Europe/Madrid: %v", err))
	}
	return l
}()

// MonthStart es el inicio del mes en curso en Europe/Madrid: el suelo del
// primer backfill (D25).
func MonthStart(now time.Time) time.Time {
	l := now.In(Madrid)
	return time.Date(l.Year(), l.Month(), 1, 0, 0, 0, 0, Madrid)
}

// ParseSince lee la fecha de una relectura: AAAA-MM-DD (inicio del día en
// Europe/Madrid) o un instante RFC 3339.
func ParseSince(s string) (time.Time, error) {
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t, nil
	}
	t, err := time.ParseInLocation(time.DateOnly, s, Madrid)
	if err != nil {
		return time.Time{}, fmt.Errorf("invalid date %q (expected YYYY-MM-DD): %w", s, err)
	}
	return t, nil
}
