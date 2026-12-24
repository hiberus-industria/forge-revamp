// Package hint compone los avisos de Forge que se ven dentro de los harnesses
// (D33): el segmento de la statusline de Claude Code, el toast de opencode y
// forge context. Solo lee la caché de contexto (sin red): la tarea resuelta y
// el gasto de hoy, los días sin confirmar y el cierre (D50, D100), el contexto
// alto (D91), los recolectores en pausa (D104) y el envío bloqueado.
package hint

import (
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/ctxcache"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/translate"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
)

// HighContext es el umbral del aviso de contexto alto (D91).
const HighContext = 70.0

// Tipos de segmento.
const (
	KindTarget     = "target"
	KindUnresolved = "unresolved"
	KindReminder   = "reminder"
	KindContext    = "context"
	KindPaused     = "paused"
	KindBlocked    = "blocked"
)

// Segment es un aviso con su texto para la persona.
type Segment struct {
	Kind string `json:"kind"`
	Text string `json:"text"`
}

// Facts es lo que se sabe sin red.
type Facts struct {
	// Cache es la caché de contexto del daemon.
	Cache ctxcache.File
	// Query es el repo y la rama del directorio de trabajo.
	Query ctxcache.Query
	// ContextPct es el % de contexto usado que da el harness (nil = no lo da).
	ContextPct *float64
}

// Result son los avisos y el contexto del que salen.
type Result struct {
	// Known dice si la caché tiene este repo y rama (si no, aún no se sabe la
	// tarea: el daemon la pide en su siguiente pasada).
	Known bool `json:"known"`
	// Context es la respuesta del servidor guardada (la de este repo y rama o,
	// si aún no está, otra para el gasto y los días sin confirmar).
	Context  *api.MeContext `json:"context"`
	Segments []Segment      `json:"segments"`
}

// Compose calcula los avisos.
func Compose(f Facts, now time.Time) Result {
	e, known, fallback := f.Cache.Lookup(f.Query)
	var r Result
	r.Known = known
	switch {
	case known:
		r.Context = &e.Context
	case fallback != nil:
		r.Context = &fallback.Context
	}
	today := now.In(translate.Madrid).Format(time.DateOnly)

	if f.Cache.Blocked != "" {
		r.Segments = append(r.Segments, Segment{KindBlocked, blockedText(f.Cache.Blocked)})
	}
	if known {
		r.Segments = append(r.Segments, targetSegment(e.Context, today))
	}
	if r.Context != nil {
		if s, ok := reminder(*r.Context, today); ok {
			r.Segments = append(r.Segments, s)
		}
	}
	if f.ContextPct != nil && *f.ContextPct >= HighContext {
		r.Segments = append(r.Segments, Segment{KindContext, fmt.Sprintf("▲ contexto %d %%", int(math.Round(*f.ContextPct)))})
	}
	for _, c := range f.Cache.Collectors {
		if c.Status != collect.StatusPaused {
			continue
		}
		name := harnesscfg.DisplayName(c.Kind)
		if c.Version != "" {
			name += " " + shortVersion(c.Version)
		}
		r.Segments = append(r.Segments, Segment{KindPaused, "◇ Forge no lee " + name})
	}
	return r
}

// Line une los segmentos en una línea.
func Line(segs []Segment) string {
	parts := make([]string, len(segs))
	for i, s := range segs {
		parts[i] = s.Text
	}
	return strings.Join(parts, "  ")
}

func targetSegment(c api.MeContext, today string) Segment {
	t := c.Target
	if t.Status != "resolved" || t.ChargeCode == nil {
		return Segment{KindUnresolved, "◇ sin tarea"}
	}
	label := t.ChargeCode.Name
	if t.ChargeCode.Number != nil && *t.ChargeCode.Number != "" {
		label = "#" + *t.ChargeCode.Number
	} else if len([]rune(label)) > 30 {
		label = string([]rune(label)[:29]) + "…"
	}
	text := "◆ " + label
	// La caché de otro día (daemon parado) no dice nada del gasto de hoy.
	if c.Today == today {
		text += " hoy " + EUR(c.TodayEUR)
	}
	return Segment{KindTarget, text}
}

// reminder es el recordatorio de días sin confirmar (05 § Recordatorio) y,
// desde el día 25, la cuenta atrás al cierre o «cierre pendiente» (D50, D100, D196).
func reminder(c api.MeContext, today string) (Segment, bool) {
	days := pastDays(c.Unconfirmed, today)
	n := len(days)
	if n == 0 {
		return Segment{}, false
	}
	var text string
	switch {
	case c.Close != nil && c.Close.Target >= today:
		left := daysUntil(today, c.Close.Target)
		text = fmt.Sprintf("◇ %s sin confirmar, %s", theme.Count(int64(n), "día", "días"), closeIn(left))
	case c.Close != nil && c.Close.DaysLeft == nil:
		// Pasó la fecha objetivo y el mes sigue abierto (D196).
		text = fmt.Sprintf("◇ %s sin confirmar, cierre pendiente", theme.Count(int64(n), "día", "días"))
	case n == 1 && days[0] == addDays(today, -1):
		text = "◇ ayer sin confirmar"
	default:
		text = "◇ " + theme.Count(int64(n), "día", "días") + " sin confirmar"
	}
	return Segment{KindReminder, text}, true
}

// pastDays son los días anteriores a hoy (una caché de ayer puede no saber
// que hoy ya es pasado: se queda con lo que tiene).
func pastDays(days []string, today string) []string {
	var out []string
	for _, d := range days {
		if d < today {
			out = append(out, d)
		}
	}
	return out
}

func closeIn(days int) string {
	switch days {
	case 0:
		return "cierre hoy"
	case 1:
		return "cierre mañana"
	default:
		return fmt.Sprintf("cierre en %d días", days)
	}
}

func daysUntil(from, to string) int {
	a, err1 := time.Parse(time.DateOnly, from)
	b, err2 := time.Parse(time.DateOnly, to)
	if err1 != nil || err2 != nil {
		return 0
	}
	return int(b.Sub(a).Hours() / 24)
}

func addDays(day string, n int) string {
	t, err := time.Parse(time.DateOnly, day)
	if err != nil {
		return ""
	}
	return t.AddDate(0, 0, n).Format(time.DateOnly)
}

func blockedText(reason string) string {
	switch reason {
	case queue.BlockedDeviceRevoked:
		return "◇ Forge: dispositivo revocado, forge login"
	case queue.BlockedNoAccess:
		return "◇ Forge: tu cuenta no tiene acceso"
	}
	return "◇ Forge: sesión caducada, forge login"
}

// shortVersion es la versión hasta el menor: «2.5.0» → «2.5».
func shortVersion(v string) string {
	parts := strings.SplitN(strings.TrimPrefix(v, "v"), ".", 3)
	if len(parts) >= 2 {
		return parts[0] + "." + parts[1]
	}
	return v
}

// EUR formatea euros exactos del servidor («11.304512») en es-ES con dos
// decimales: «11,30 €», «1.234,56 €».
func EUR(exact string) string {
	f, err := strconv.ParseFloat(strings.TrimSpace(exact), 64)
	if err != nil {
		return exact + " €"
	}
	cents := int64(math.Round(math.Abs(f) * 100))
	s := theme.Int(cents/100) + "," + fmt.Sprintf("%02d", cents%100) + " €"
	if f < 0 && cents > 0 {
		return "-" + s
	}
	return s
}
