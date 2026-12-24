package collect

import "github.com/hiberus-industria/forge/cli/internal/semver"

// VersionStatus sitúa una versión del harness frente al rango probado.
type VersionStatus int

// Posiciones de una versión frente al rango probado (D104).
const (
	VersionUnknown VersionStatus = iota // sin versión o no comparable
	VersionTested                       // dentro del rango
	VersionNewer                        // posterior: «versión no probada»
	VersionOlder                        // anterior: doctor recomienda actualizar el harness
)

// Classify sitúa v frente al rango.
func (r VersionRange) Classify(v string) VersionStatus {
	if v == "" {
		return VersionUnknown
	}
	if r.Max != "" {
		if c, ok := semver.Compare(v, r.Max); !ok {
			return VersionUnknown
		} else if c > 0 {
			return VersionNewer
		}
	}
	if r.Min != "" {
		if c, ok := semver.Compare(v, r.Min); !ok {
			return VersionUnknown
		} else if c < 0 {
			return VersionOlder
		}
	}
	return VersionTested
}
