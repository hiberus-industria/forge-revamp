// Package ctxcache es la caché del contexto que enseñan la statusline, el
// toast y forge status (05 § Contexto para statusline / toast): la respuesta de
// GET /v1/me/context por repo y rama, los recolectores en pausa y el envío
// bloqueado. La escribe el daemon (y forge use) y la leen los comandos sin red
// en pocos milisegundos: un JSON en ~/forge/state que se sustituye entero.
//
// Qué repos y ramas refresca el daemon lo dicen los propios comandos: cada
// lectura anota su clave en state/context-wanted/ y el daemon refresca las
// pedidas en las últimas horas.
package ctxcache

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/gofrs/flock"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// TTL es cuánto vale una entrada antes de que el daemon la refresque.
const TTL = 5 * time.Minute

// WantedFor es cuánto tiempo sigue el daemon refrescando una clave pedida.
const WantedFor = 8 * time.Hour

// wantEvery limita cuántas veces se anota la misma clave: una por minuto.
const wantEvery = time.Minute

// formatVersion cambia si cambia la forma del fichero: uno de otra versión
// se ignora (se rehace en la siguiente pasada del daemon).
const formatVersion = 1

// Query es el repo y la rama de un directorio de trabajo (vacíos fuera de un
// repo: solo cuenta el contexto activo).
type Query struct {
	Repo   string `json:"repo"`
	Branch string `json:"branch"`
}

// Key es la clave de la caché para un repo y una rama.
func (q Query) Key() string { return q.Repo + "\n" + q.Branch }

// Entry es el contexto de un repo y una rama.
type Entry struct {
	Query
	FetchedAt time.Time     `json:"fetchedAt"`
	Context   api.MeContext `json:"context"`
	// Stale: algo cambió (forge use) y el daemon debe pedirla otra vez,
	// aunque no haya pasado el TTL. Mientras, se sigue enseñando.
	Stale bool `json:"stale,omitempty"`
}

// Collector es un recolector en pausa o con versión no probada (D104).
type Collector struct {
	Kind    string `json:"kind"`
	Version string `json:"version,omitempty"`
	// Status es paused o untested.
	Status string `json:"status"`
}

// File es todo lo guardado.
type File struct {
	Version    int              `json:"version"`
	Entries    map[string]Entry `json:"entries"`
	Collectors []Collector      `json:"collectors"`
	// Blocked es el motivo por el que no se envía (sesión caducada,
	// dispositivo revocado, cuenta sin acceso); vacío si se envía.
	Blocked   string    `json:"blocked,omitempty"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// Cache es la caché en un centro Forge.
type Cache struct {
	path   string
	lock   string
	wanted string
	now    func() time.Time
}

// New crea la caché dentro de la carpeta state/ del centro.
func New(stateDir string) Cache {
	return Cache{
		path:   filepath.Join(stateDir, "context.json"),
		lock:   filepath.Join(stateDir, "context.lock"),
		wanted: filepath.Join(stateDir, "context-wanted"),
		now:    time.Now,
	}
}

// WithClock cambia el reloj (tests).
func (c Cache) WithClock(now func() time.Time) Cache {
	c.now = now
	return c
}

// Read lee la caché. Sin fichero (o de otra versión) devuelve una vacía.
func (c Cache) Read() (File, error) {
	raw, err := os.ReadFile(c.path)
	if errors.Is(err, fs.ErrNotExist) {
		return File{Entries: map[string]Entry{}}, nil
	}
	if err != nil {
		return File{}, fmt.Errorf("read context cache: %w", err)
	}
	var f File
	if err := json.Unmarshal(raw, &f); err != nil || f.Version != formatVersion {
		return File{Entries: map[string]Entry{}}, nil //nolint:nilerr // una caché corrupta se rehace
	}
	if f.Entries == nil {
		f.Entries = map[string]Entry{}
	}
	return f, nil
}

// Update lee, cambia y guarda la caché con el lock de escritura tomado (el
// daemon y forge use escriben; los lectores no esperan: ven el fichero viejo
// o el nuevo).
func (c Cache) Update(ctx context.Context, fn func(f *File)) error {
	l := flock.New(c.lock, flock.SetPermissions(0o600))
	ok, err := l.TryLockContext(ctx, 20*time.Millisecond)
	if err != nil {
		return fmt.Errorf("lock context cache: %w", err)
	}
	if !ok {
		return errors.New("lock context cache: not acquired")
	}
	defer func() { _ = l.Unlock() }()
	f, err := c.Read()
	if err != nil {
		return err
	}
	fn(&f)
	f.Version, f.UpdatedAt = formatVersion, c.now().UTC()
	raw, err := json.Marshal(f)
	if err != nil {
		return fmt.Errorf("encode context cache: %w", err)
	}
	return textfile.WriteAtomic(c.path, raw, 0o600)
}

// Lookup busca el contexto de q. ok = false si no está (aún no lo ha pedido
// el daemon); entonces fallback es General, que sirve para el gasto y los días
// sin confirmar.
func (f File) Lookup(q Query) (e Entry, ok bool, fallback *Entry) {
	if e, ok := f.Entries[q.Key()]; ok {
		return e, true, nil
	}
	return Entry{}, false, f.General()
}

// General es una entrada para lo que no depende del repo (gasto, días sin
// confirmar, cierre): la de sin repo o, si no está, la más reciente.
func (f File) General() *Entry {
	if e, ok := f.Entries[Query{}.Key()]; ok {
		return &e
	}
	var newest *Entry
	for _, e := range f.Entries {
		if newest == nil || e.FetchedAt.After(newest.FetchedAt) {
			e := e
			newest = &e
		}
	}
	return newest
}

// Want anota que un comando pidió q: el daemon la refresca mientras se siga
// pidiendo. Barato: como mucho una escritura por clave y minuto.
func (c Cache) Want(q Query) error {
	p := filepath.Join(c.wanted, wantedName(q))
	if info, err := os.Stat(p); err == nil && c.now().Sub(info.ModTime()) < wantEvery {
		return nil
	}
	raw, err := json.Marshal(q)
	if err != nil {
		return fmt.Errorf("encode wanted context: %w", err)
	}
	if err := os.MkdirAll(c.wanted, 0o700); err != nil {
		return fmt.Errorf("create %s: %w", c.wanted, err)
	}
	if err := textfile.WriteAtomic(p, raw, 0o600); err != nil {
		return err
	}
	now := c.now()
	if err := os.Chtimes(p, now, now); err != nil {
		return fmt.Errorf("touch wanted context: %w", err)
	}
	return nil
}

// Wanted son las claves pedidas en las últimas WantedFor horas, la más
// reciente primero. Borra las más antiguas.
func (c Cache) Wanted() ([]Query, error) {
	entries, err := os.ReadDir(c.wanted)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("list wanted contexts: %w", err)
	}
	type wanted struct {
		q  Query
		at time.Time
	}
	var out []wanted
	for _, e := range entries {
		if e.IsDir() || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		p := filepath.Join(c.wanted, e.Name())
		info, err := e.Info()
		if err != nil {
			continue
		}
		if c.now().Sub(info.ModTime()) > WantedFor {
			_ = os.Remove(p)
			continue
		}
		raw, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		var q Query
		if json.Unmarshal(raw, &q) != nil {
			_ = os.Remove(p)
			continue
		}
		out = append(out, wanted{q, info.ModTime()})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].at.After(out[j].at) })
	qs := make([]Query, len(out))
	for i, w := range out {
		qs[i] = w.q
	}
	return qs, nil
}

func wantedName(q Query) string {
	sum := sha256.Sum256([]byte(q.Key()))
	return hex.EncodeToString(sum[:8])
}

// Fetcher pide el contexto al servidor (api.Client).
type Fetcher interface {
	Context(ctx context.Context, q api.ContextQuery) (api.MeContext, error)
}

// maxPerPass limita las peticiones de una pasada.
const maxPerPass = 20

// Refresh pide al servidor las claves sin entrada o caducadas (con
// onlyMissing, solo las que no tienen entrada) y las guarda. Siempre incluye
// la clave sin repo. Devuelve cuántas pidió; un fallo de red para la pasada y
// deja lo que hubiera (la caché vieja sirve mejor que nada).
func (c Cache) Refresh(ctx context.Context, f Fetcher, deviceID string, qs []Query, onlyMissing bool) (int, error) {
	current, err := c.Read()
	if err != nil {
		return 0, err
	}
	seen := map[string]bool{}
	var due []Query
	for _, q := range append([]Query{{}}, qs...) {
		if seen[q.Key()] {
			continue
		}
		seen[q.Key()] = true
		e, ok := current.Entries[q.Key()]
		if ok && (onlyMissing || (!e.Stale && c.now().Sub(e.FetchedAt) < TTL)) {
			continue
		}
		due = append(due, q)
	}
	if len(due) > maxPerPass {
		due = due[:maxPerPass]
	}
	fetched := map[string]Entry{}
	var fetchErr error
	for _, q := range due {
		mc, err := f.Context(ctx, api.ContextQuery{Repo: q.Repo, Branch: q.Branch, DeviceID: deviceID})
		if err != nil {
			fetchErr = fmt.Errorf("refresh context %q: %w", q.Repo+"@"+q.Branch, err)
			break
		}
		fetched[q.Key()] = Entry{Query: q, FetchedAt: c.now().UTC(), Context: mc}
	}
	if len(fetched) > 0 {
		if err := c.Update(ctx, func(file *File) {
			for k, e := range fetched {
				file.Entries[k] = e
			}
			// Lo que ya nadie pide sale de la caché.
			for k := range file.Entries {
				if !seen[k] {
					delete(file.Entries, k)
				}
			}
		}); err != nil {
			return len(fetched), errors.Join(fetchErr, err)
		}
	}
	return len(fetched), fetchErr
}

// Put guarda una entrada recién pedida (forge use, tras cambiar el contexto).
func (c Cache) Put(ctx context.Context, q Query, mc api.MeContext) error {
	return c.Update(ctx, func(f *File) {
		f.Entries[q.Key()] = Entry{Query: q, FetchedAt: c.now().UTC(), Context: mc}
	})
}

// Invalidate marca todas las entradas como caducadas: el daemon las pide de
// nuevo en su siguiente pasada (tras forge use --clear sin red, p. ej.).
func (c Cache) Invalidate(ctx context.Context) error {
	return c.Update(ctx, func(f *File) {
		for k, e := range f.Entries {
			e.Stale = true
			f.Entries[k] = e
		}
	})
}

// SetStatus guarda los recolectores en pausa o sin probar y el bloqueo del
// envío (lo hace el daemon en cada pasada).
func (c Cache) SetStatus(ctx context.Context, collectors []Collector, blocked string) error {
	return c.Update(ctx, func(f *File) {
		f.Collectors, f.Blocked = collectors, blocked
	})
}
