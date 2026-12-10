package collect

import (
	"strconv"
	"strings"
)

// CompareVersions compara versiones con números separados por puntos
// ("2.1.340", "v1.0.124", "2.5.0-beta.1"): -1, 0 o 1. Se comparan los números
// del principio de cada parte; un sufijo de prerelease no cuenta. ok es false
// si alguna no empieza por un número.
func CompareVersions(a, b string) (cmp int, ok bool) {
	pa, oka := versionParts(a)
	pb, okb := versionParts(b)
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

func versionParts(v string) ([]int, bool) {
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

// VersionStatus sitúa una versión del harness frente al rango probado.
type VersionStatus int

// Posiciones de una versión frente al rango probado (D104).
const (
	VersionUnknown VersionStatus = iota // sin versión o no comparable
	VersionTested                       // dentro del rango
	VersionNewer                        // posterior: «versión no probada»
	VersionOlder                        // anterior: doctor recomienda actualizar el harness
)

// Classify sitúa version frente al rango.
func (r VersionRange) Classify(version string) VersionStatus {
	if version == "" {
		return VersionUnknown
	}
	if r.Max != "" {
		if c, ok := CompareVersions(version, r.Max); !ok {
			return VersionUnknown
		} else if c > 0 {
			return VersionNewer
		}
	}
	if r.Min != "" {
		if c, ok := CompareVersions(version, r.Min); !ok {
			return VersionUnknown
		} else if c < 0 {
			return VersionOlder
		}
	}
	return VersionTested
}
