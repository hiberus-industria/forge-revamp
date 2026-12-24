// Package channels filtra los consumos por canal antes de encolarlos (D58):
// solo se envían los (herramienta, proveedor) que paga Hiberus; del resto solo
// se cuenta cuántos hay, para el heartbeat.
package channels

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

// AnyProvider es el comodín de proveedor de una herramienta.
const AnyProvider = "*"

// ErrNoList indica que aún no hay lista de canales: sin ella no se lee nada,
// para no descartar por error (08 § Daemon).
var ErrNoList = errors.New("no channel list yet")

const cacheKey = "channels"

// cached es la lista guardada en settings.
type cached struct {
	FetchedAt time.Time     `json:"fetchedAt"`
	Items     []api.Channel `json:"items"`
}

// Filter decide qué canales se envían.
type Filter struct {
	allowed map[string]map[string]bool // toolKind → provider (o "*")
}

// NewFilter construye el filtro desde la lista del servidor.
func NewFilter(items []api.Channel) Filter {
	f := Filter{allowed: map[string]map[string]bool{}}
	for _, c := range items {
		if f.allowed[c.ToolKind] == nil {
			f.allowed[c.ToolKind] = map[string]bool{}
		}
		f.allowed[c.ToolKind][c.Provider] = true
	}
	return f
}

// Allows dice si un consumo de esa herramienta y proveedor se envía. La lista
// solo tiene canales permitidos, así que la entrada exacta y el comodín dan el
// mismo resultado; se mira primero la exacta, como en el servidor.
func (f Filter) Allows(toolKind, providerRaw string) bool {
	p := f.allowed[toolKind]
	return p[providerRaw] || p[AnyProvider]
}

// Split separa los eventos que se envían de los descartados, contados por canal.
func (f Filter) Split(events []event.UsageEvent) (keep []event.UsageEvent, discarded map[api.DiscardedChannel]int64) {
	discarded = map[api.DiscardedChannel]int64{}
	for _, e := range events {
		if f.Allows(e.Tool.Kind, e.Provider.Raw) {
			keep = append(keep, e)
			continue
		}
		discarded[api.DiscardedChannel{ToolKind: e.Tool.Kind, ProviderRaw: e.Provider.Raw}]++
	}
	return keep, discarded
}

// Lister es la parte de la API que lee la lista.
type Lister interface {
	Channels(ctx context.Context) ([]api.Channel, error)
}

// Store guarda la lista y los contadores en state.db.
type Store struct {
	db  *sql.DB
	now func() time.Time
}

// NewStore crea el almacén.
func NewStore(db *sql.DB) *Store { return &Store{db: db, now: time.Now} }

// Refresh pide la lista al servidor si la cacheada es más vieja que maxAge y
// la guarda. Si el servidor no responde, sigue valiendo la cacheada, y fresh es
// false; sin ninguna, devuelve ErrNoList (envuelto junto al error de red).
func (s *Store) Refresh(ctx context.Context, l Lister, maxAge time.Duration) (f Filter, fresh bool, err error) {
	c, err := s.load(ctx)
	if err != nil {
		return Filter{}, false, err
	}
	if c != nil && s.now().Sub(c.FetchedAt) < maxAge {
		return NewFilter(c.Items), true, nil
	}
	items, fetchErr := l.Channels(ctx)
	if fetchErr != nil {
		if c != nil {
			return NewFilter(c.Items), false, nil
		}
		return Filter{}, false, errors.Join(ErrNoList, fetchErr)
	}
	raw, err := json.Marshal(cached{FetchedAt: s.now().UTC(), Items: items})
	if err != nil {
		return Filter{}, false, fmt.Errorf("encode channel list: %w", err)
	}
	if err := statedb.Set(ctx, s.db, cacheKey, string(raw)); err != nil {
		return Filter{}, false, err
	}
	return NewFilter(items), true, s.forgetMapped(ctx, items)
}

// forgetMapped borra los contadores de los canales que ya se envían: decían que
// faltaba mapearlos.
func (s *Store) forgetMapped(ctx context.Context, items []api.Channel) error {
	for _, c := range items {
		_, err := s.db.ExecContext(ctx, "DELETE FROM discarded_channels WHERE tool_kind = ? AND ? IN (provider_raw, ?)",
			c.ToolKind, c.Provider, AnyProvider)
		if err != nil {
			return fmt.Errorf("forget mapped channel %s/%s: %w", c.ToolKind, c.Provider, err)
		}
	}
	return nil
}

func (s *Store) load(ctx context.Context) (*cached, error) {
	raw, err := statedb.Get(ctx, s.db, cacheKey)
	if errors.Is(err, statedb.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var c cached
	if err := json.Unmarshal([]byte(raw), &c); err != nil {
		return nil, fmt.Errorf("decode channel list: %w", err)
	}
	return &c, nil
}

// AddDiscarded suma descartados a los contadores acumulados del dispositivo.
// Son totales desde la instalación: el servidor guarda el último heartbeat, y
// un total no se pierde si falla un heartbeat.
func (s *Store) AddDiscarded(ctx context.Context, d map[api.DiscardedChannel]int64) error {
	return AddDiscardedTo(ctx, s.db, d)
}

// Execer es *sql.DB o *sql.Tx.
type Execer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

// AddDiscardedTo es AddDiscarded sobre una conexión o transacción dada.
func AddDiscardedTo(ctx context.Context, db Execer, d map[api.DiscardedChannel]int64) error {
	for ch, n := range d {
		_, err := db.ExecContext(ctx, `
			INSERT INTO discarded_channels (tool_kind, provider_raw, count) VALUES (?, ?, ?)
			ON CONFLICT (tool_kind, provider_raw) DO UPDATE SET count = count + excluded.count`,
			ch.ToolKind, ch.ProviderRaw, n)
		if err != nil {
			return fmt.Errorf("count discarded %s/%s: %w", ch.ToolKind, ch.ProviderRaw, err)
		}
	}
	return nil
}

// maxDiscarded es el tope de canales del heartbeat (contracts/openapi.yaml).
const maxDiscarded = 200

// Discarded devuelve los contadores para el heartbeat (los 200 mayores).
func (s *Store) Discarded(ctx context.Context) ([]api.DiscardedChannel, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT tool_kind, provider_raw, count FROM discarded_channels
		 ORDER BY count DESC, tool_kind, provider_raw LIMIT ?`, maxDiscarded)
	if err != nil {
		return nil, fmt.Errorf("read discarded channels: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := []api.DiscardedChannel{}
	for rows.Next() {
		var d api.DiscardedChannel
		if err := rows.Scan(&d.ToolKind, &d.ProviderRaw, &d.Count); err != nil {
			return nil, fmt.Errorf("scan discarded channel: %w", err)
		}
		out = append(out, d)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate discarded channels: %w", err)
	}
	return out, nil
}
