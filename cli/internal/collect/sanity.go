package collect

import (
	"time"

	"github.com/hiberus-industria/forge/cli/internal/event"
)

// Motivos de descarte de las comprobaciones de sentido comunes (04 § Cambios
// de formato). Los de cada recolector se suman a estos.
const (
	MalformedNegativeTokens = "negative_tokens"
	MalformedNegativeCost   = "negative_cost"
	MalformedFuture         = "occurred_in_future"
	MalformedTooOld         = "occurred_before_2024"
	MalformedContract       = "contract_invalid"
)

// minOccurredAt es la fecha más antigua razonable de un consumo.
var minOccurredAt = time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC)

// Check aplica las comprobaciones de sentido comunes a un evento ya
// traducido. Devuelve el motivo si no pasa ("" si pasa). Son fijas: sin
// detección estadística (D104).
func Check(e *event.UsageEvent, now time.Time, futureSkew time.Duration) string {
	t := e.Tokens
	for _, n := range []int{t.Input, t.Output, t.CacheRead, t.CacheWrite5M, t.CacheWrite1H, t.Reasoning} {
		if n < 0 {
			return MalformedNegativeTokens
		}
	}
	for _, v := range []*float64{e.Reported.CostUSD, e.Reported.Credits} {
		if v != nil && *v < 0 {
			return MalformedNegativeCost
		}
	}
	switch {
	case e.OccurredAt.After(now.Add(futureSkew)):
		return MalformedFuture
	case e.OccurredAt.Before(minOccurredAt):
		return MalformedTooOld
	}
	// El contrato completo, con las mismas reglas que el servidor.
	if err := e.Validate(); err != nil {
		return MalformedContract
	}
	return ""
}
