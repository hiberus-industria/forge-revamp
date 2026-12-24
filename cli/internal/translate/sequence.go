package translate

import (
	"slices"
	"time"
)

// sequence busca huecos en event.sequence de Claude Code: cada proceso numera desde 0
// todos sus eventos, y un número que no llega es una señal perdida (12-telemetry.md
// § Cuando no llega algo). Ninguna señal dice de qué proceso es, así que ante la duda
// no hay hueco:
//   - si el número baja, es otro proceso que sigue la sesión;
//   - los que faltan en una sesión pueden haber llegado con otra: /clear abre una y
//     sigue la cuenta;
//   - un envío puede llegar después que el siguiente: se le da un rato.
type sequence struct {
	Runs  []run  `json:"runs,omitempty"`
	Holes []hole `json:"holes,omitempty"`
}

// run son números seguidos de una sesión.
type run struct {
	Session string    `json:"session"`
	From    int       `json:"from"`
	To      int       `json:"to"`
	Start   time.Time `json:"start"`
	End     time.Time `json:"end"`
}

// hole son números que faltan, y entre qué horas tendrían que haber salido.
type hole struct {
	From   int       `json:"from"`
	To     int       `json:"to"`
	After  time.Time `json:"after"`
	Before time.Time `json:"before"`
	Seen   time.Time `json:"seen"`
}

const (
	// holeGrace es lo que se espera a que llegue lo que falta.
	holeGrace = 5 * time.Minute
	// runLife y maxRuns limitan lo que se recuerda.
	runLife = 24 * time.Hour
	maxRuns = 500
)

// see apunta el número n de una sesión, de la hora at y recibido en now, y devuelve
// cuántos dan ya por perdidos.
func (q *sequence) see(session string, n int, at, now time.Time) int {
	q.fill(n, n, at, at)
	q.add(session, n, at, now)
	q.Runs = slices.DeleteFunc(q.Runs, func(r run) bool { return now.Sub(r.End) > runLife })
	if extra := len(q.Runs) - maxRuns; extra > 0 {
		q.Runs = slices.Delete(q.Runs, 0, extra)
	}
	missing := 0
	q.Holes = slices.DeleteFunc(q.Holes, func(h hole) bool {
		late := now.Sub(h.Seen) >= holeGrace
		if late {
			missing += h.To - h.From + 1
		}
		return late
	})
	return missing
}

func (q *sequence) add(session string, n int, at, now time.Time) {
	best := -1 // la que mejor sigue n: la que se queda más cerca por debajo y, si no, la más reciente
	for i, r := range q.Runs {
		if r.Session != session {
			continue
		}
		if n >= r.From && n <= r.To && !at.Before(r.Start) && !at.After(r.End) {
			return // repetido, o el que faltaba
		}
		if r.To < n && (best < 0 || r.To > q.Runs[best].To || r.To == q.Runs[best].To && r.End.After(q.Runs[best].End)) {
			best = i
		}
	}
	if best < 0 {
		q.Runs = append(q.Runs, run{Session: session, From: n, To: n, Start: at, End: at})
		return
	}
	r := q.Runs[best]
	if n > r.To+1 && !at.Before(r.End) {
		q.Holes = append(q.Holes, hole{From: r.To + 1, To: n - 1, After: r.End, Before: at, Seen: now})
		for i, other := range q.Runs {
			if i != best {
				q.fill(other.From, other.To, other.Start, other.End)
			}
		}
	}
	r.To = n
	if at.After(r.End) {
		r.End = at
	}
	q.Runs[best] = r
}

// fill quita de los huecos los números from a to, si llegaron entre sus horas.
func (q *sequence) fill(from, to int, start, end time.Time) {
	var out []hole
	for _, h := range q.Holes {
		if to < h.From || from > h.To || start.After(h.Before) || end.Before(h.After) {
			out = append(out, h)
			continue
		}
		if h.From < from {
			left := h
			left.To = from - 1
			out = append(out, left)
		}
		if h.To > to {
			right := h
			right.From = to + 1
			out = append(out, right)
		}
	}
	q.Holes = out
}
