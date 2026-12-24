// Package semver compara versiones del CLI y de las herramientas.
package semver

import (
	"strconv"
	"strings"
)

// Compare compara versiones con números separados por puntos
// ("2.1.340", "v1.0.124", "2.5.0-beta.1"): -1, 0 o 1. Se comparan los números
// del principio de cada parte; un sufijo de prerelease no cuenta. ok es false
// si alguna no empieza por un número.
func Compare(a, b string) (cmp int, ok bool) {
	pa, oka := parts(a)
	pb, okb := parts(b)
	if !oka || !okb {
		return 0, false
	}
	for i := range max(len(pa), len(pb)) {
		var x, y int
		if i < len(pa) {
			x = pa[i]
		}
		if i < len(pb) {
			y = pb[i]
		}
		switch {
		case x < y:
			return -1, true
		case x > y:
			return 1, true
		}
	}
	return 0, true
}

func parts(v string) ([]int, bool) {
	v = strings.TrimPrefix(strings.TrimSpace(v), "v")
	if i := strings.IndexAny(v, "-+ "); i >= 0 {
		v = v[:i]
	}
	if v == "" {
		return nil, false
	}
	var out []int
	for _, p := range strings.Split(v, ".") {
		n, err := strconv.Atoi(p)
		if err != nil || n < 0 {
			return nil, false
		}
		out = append(out, n)
	}
	return out, true
}
