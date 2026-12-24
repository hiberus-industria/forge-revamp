// Package fake son recolectores de pruebas, sin harness real:
//
//   - Generator inventa consumos en cada pasada (daemon de desarrollo con
//     Aspire, tests del envío). No usa cursor.
//   - File lee un harness inventado de ficheros JSONL con la base común de
//     collect (cursor por fichero, ErrFormat, actividad, schema, fixtures):
//     es el que prueba la política de D104.
//
// No se usan en producción.
package fake

import (
	"context"
	"fmt"
	"strconv"
	"sync/atomic"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
)

// Kind es el tool.kind de sus eventos.
const Kind = "fake"

// Generator genera Count consumos por pasada del proveedor Provider.
type Generator struct {
	// Tool es el tool.kind de los eventos (por defecto Kind).
	Tool     string
	Provider string
	Count    int
	Now      func() time.Time
	seq      atomic.Int64
	session  string
}

// NewGenerator crea un generador con una sesión propia.
func NewGenerator(provider string, count int) *Generator {
	return &Generator{Tool: Kind, Provider: provider, Count: count, Now: time.Now,
		session: strconv.FormatInt(time.Now().UnixNano(), 36)}
}

// Kind identifica al recolector.
func (g *Generator) Kind() string {
	if g.Tool == "" {
		return Kind
	}
	return g.Tool
}

// Detect lo da siempre por instalado.
func (g *Generator) Detect(collect.Env) harnesscfg.Detection {
	return harnesscfg.Detection{Installed: true, Version: "1.0.0"}
}

// Tested no limita versiones.
func (g *Generator) Tested() collect.VersionRange { return collect.VersionRange{} }

// Activity es siempre false: no hay fuente.
func (g *Generator) Activity(collect.Env, time.Time) bool { return false }

// Collect genera los consumos de una pasada.
func (g *Generator) Collect(_ context.Context, _ collect.Env, cur collect.Cursor, _ time.Time) (collect.Batch, collect.Cursor, error) {
	tool := g.Kind()
	b := collect.Batch{Events: make([]event.UsageEvent, 0, g.Count), Read: g.Count}
	for range g.Count {
		n := g.seq.Add(1)
		id, err := event.ID(tool, g.session, strconv.FormatInt(n, 10))
		if err != nil {
			return collect.Batch{}, cur, fmt.Errorf("fake event id: %w", err)
		}
		b.Events = append(b.Events, event.UsageEvent{
			Schema:     event.SchemaVersion,
			EventID:    id,
			OccurredAt: g.Now().UTC().Truncate(time.Millisecond),
			Tool:       event.Tool{Kind: tool},
			ParserRev:  1,
			Session:    event.Session{ExternalID: g.session},
			Provider:   event.Provider{Raw: g.Provider},
			Model:      event.Model{Raw: "fake-model"},
			Tokens:     event.Tokens{Input: 100, Output: 50},
			Speed:      "standard",
			Estimated:  true,
		})
	}
	return b, cur, nil
}
