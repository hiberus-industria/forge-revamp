// Package fake es un recolector de pruebas: genera un consumo sintético por
// pasada, sin leer ninguna fuente. Sirve para probar el daemon (cola, canales,
// envío) antes de tener recolectores reales (P1.3b1). No se usa en producción.
package fake

import (
	"context"
	"fmt"
	"strconv"
	"sync/atomic"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/event"
)

// Kind es el tool.kind de sus eventos.
const Kind = "fake"

// Collector genera Count consumos por pasada del proveedor Provider.
type Collector struct {
	// Tool es el tool.kind de los eventos (por defecto Kind).
	Tool     string
	Provider string
	Count    int
	Now      func() time.Time
	seq      atomic.Int64
	session  string
}

// New crea un recolector falso con una sesión propia.
func New(provider string, count int) *Collector {
	return &Collector{Tool: Kind, Provider: provider, Count: count, Now: time.Now,
		session: strconv.FormatInt(time.Now().UnixNano(), 36)}
}

// Kind identifica al recolector.
func (c *Collector) Kind() string { return Kind }

// Collect genera los consumos de una pasada.
func (c *Collector) Collect(_ context.Context, deviceID string) ([]event.UsageEvent, error) {
	tool := c.Tool
	if tool == "" {
		tool = Kind
	}
	out := make([]event.UsageEvent, 0, c.Count)
	for range c.Count {
		n := c.seq.Add(1)
		id, err := event.ID(tool, c.session, strconv.FormatInt(n, 10))
		if err != nil {
			return nil, fmt.Errorf("fake event id: %w", err)
		}
		e := event.UsageEvent{
			Schema:     event.SchemaVersion,
			EventID:    id,
			OccurredAt: c.Now().UTC().Truncate(time.Millisecond),
			DeviceID:   deviceID,
			Tool:       event.Tool{Kind: tool},
			ParserRev:  1,
			Session:    event.Session{ExternalID: c.session},
			Provider:   event.Provider{Raw: c.Provider},
			Model:      event.Model{Raw: "fake-model"},
			Tokens:     event.Tokens{Input: 100, Output: 50},
			Speed:      "standard",
			Estimated:  true,
		}
		if err := e.Validate(); err != nil {
			return nil, fmt.Errorf("fake event: %w", err)
		}
		out = append(out, e)
	}
	return out, nil
}
