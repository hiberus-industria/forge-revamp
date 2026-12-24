// Package opencode traduce la base de datos local de opencode a UsageEvent v1
// (04 § opencode v2, D89, D101, D109, D111, D113).
//
// Fuente: ${XDG_DATA_HOME:-~/.local/share}/opencode/opencode*.db (los canales
// no estándar escriben opencode-<canal>.db) y $OPENCODE_DB si está definida.
// SQLite en WAL: se abre en solo lectura, con busy_timeout y consultas cortas.
//
// v2 (tablas session_v2 y session_message) es la principal; una BD solo con
// las tablas de v1 (session y message) se lee igual. Si existen las dos, solo
// v2: al migrar, v2 importa v1 conservando los id y v1 queda congelada.
//
// Solo se leen las rutas JSON de una lista blanca (principio 7, D4): nunca
// $.content, $.summary de la compactación ni texto alguno (ver query.go).
package opencode

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	_ "modernc.org/sqlite" // driver "sqlite"
)

// Kind es el tool.kind de opencode.
const Kind = "opencode"

// ParserRev es la revisión del parser (D56): se sube si una corrección cambia
// lo que se emite para las mismas filas.
const ParserRev = 1

// DBEnv cambia la ruta de la BD de opencode (relativa: bajo su carpeta de
// datos).
const DBEnv = "OPENCODE_DB"

// Window es cuánto se mira hacia atrás por time_created desde la última
// llamada leída: una fila se crea al empezar la llamada y se completa al
// terminar. Una fila que no se completa en ese plazo se da por abandonada.
const Window = 24 * time.Hour

// tested es el rango de versiones de los fixtures de testdata/ (D104).
var tested = collect.VersionRange{Min: "1.15.13", Max: "2.4.3"}

// Collector lee las BD de opencode.
type Collector struct {
	Range collect.VersionRange
}

// New crea el recolector con el rango probado.
func New() *Collector { return &Collector{Range: tested} }

// Kind identifica al recolector.
func (c *Collector) Kind() string { return Kind }

// Tested es el rango con fixtures.
func (c *Collector) Tested() collect.VersionRange { return c.Range }

// dataDir es la carpeta de datos de opencode (global-roots.ts): también en
// Windows y macOS cuelga de ~/.local/share.
func dataDir(env collect.Env) string {
	base := env.Env("XDG_DATA_HOME")
	if base == "" {
		base = filepath.Join(env.UserHome, ".local", "share")
	}
	return filepath.Join(base, "opencode")
}

// databases son las BD que existen, ordenadas.
func databases(env collect.Env) []string {
	dir := dataDir(env)
	found, _ := filepath.Glob(filepath.Join(dir, "opencode*.db"))
	if p := env.Env(DBEnv); p != "" {
		if !filepath.IsAbs(p) {
			p = filepath.Join(dir, p)
		}
		found = append(found, filepath.Clean(p))
	}
	var out []string
	for _, p := range found {
		if info, err := os.Stat(p); err == nil && info.Mode().IsRegular() && !slices.Contains(out, p) {
			out = append(out, p)
		}
	}
	slices.Sort(out)
	return out
}

// open abre una BD en solo lectura, sin bloquear a opencode (WAL).
func open(path string) (*sql.DB, error) {
	q := url.Values{}
	q.Add("mode", "ro")
	q.Add("_pragma", "query_only(1)")
	q.Add("_pragma", "busy_timeout(5000)")
	db, err := sql.Open("sqlite", "file:"+filepath.ToSlash(path)+"?"+q.Encode())
	if err != nil {
		return nil, fmt.Errorf("open opencode db: %w", err)
	}
	db.SetMaxOpenConns(1)
	return db, nil
}

// Detect lo da por instalado si existe alguna BD. La versión es la de la
// sesión creada más recientemente (session_v2.version), sin lanzar el binario.
func (c *Collector) Detect(env collect.Env) harnesscfg.Detection {
	dbs := databases(env)
	if len(dbs) == 0 {
		return harnesscfg.Detection{}
	}
	det := harnesscfg.Detection{Installed: true, Paths: dbs}
	var newestAt int64
	for _, p := range dbs {
		at, v := newestSession(p)
		if v != "" && at >= newestAt {
			newestAt, det.Version = at, v
		}
	}
	return det
}

func newestSession(path string) (int64, string) {
	db, err := open(path)
	if err != nil {
		return 0, ""
	}
	defer func() { _ = db.Close() }()
	ctx := context.Background()
	sh, err := readShape(ctx, db)
	if err != nil {
		return 0, ""
	}
	table := "session"
	if sh.v2 {
		table = "session_v2"
	} else if !sh.v1 {
		return 0, ""
	}
	var at int64
	var v sql.NullString
	err = db.QueryRowContext(ctx, "SELECT time_created, version FROM "+table+
		" WHERE version IS NOT NULL AND version != '' ORDER BY time_created DESC LIMIT 1").Scan(&at, &v)
	if err != nil {
		return 0, ""
	}
	return at, v.String
}

// Activity mira si hay mensajes nuevos de la persona desde since: filas
// session_message de tipo user por time_created, sin leer data (D104). En
// una BD solo v1, cualquier mensaje nuevo.
func (c *Collector) Activity(env collect.Env, since time.Time) bool {
	for _, p := range databases(env) {
		if activity(p, since) {
			return true
		}
	}
	return false
}

func activity(path string, since time.Time) bool {
	db, err := open(path)
	if err != nil {
		return false
	}
	defer func() { _ = db.Close() }()
	ctx := context.Background()
	sh, err := readShape(ctx, db)
	if err != nil {
		return false
	}
	var q string
	switch {
	case sh.v2:
		q = "SELECT EXISTS(SELECT 1 FROM session_message WHERE time_created > ? AND type = 'user')"
	case sh.v1:
		q = "SELECT EXISTS(SELECT 1 FROM message WHERE time_created > ?)"
	default:
		return false
	}
	var ok bool
	return db.QueryRowContext(ctx, q, since.UnixMilli()).Scan(&ok) == nil && ok
}

// dbState es lo que se guarda por BD en el cursor (FileCursor.State): la
// marca de agua de time_updated de las filas ya leídas y los id leídos en ese
// mismo milisegundo. Solo números e ids.
type dbState struct {
	Updated int64    `json:"updated"`
	IDs     []string `json:"ids,omitempty"`
}

// Collect lee de cada BD las llamadas completadas desde su marca de agua.
func (c *Collector) Collect(ctx context.Context, env collect.Env, cur collect.Cursor, since time.Time) (collect.Batch, collect.Cursor, error) {
	dbs := databases(env)
	if len(dbs) == 0 {
		return collect.Batch{}, cur, collect.FormatError("missing opencode database")
	}
	t := &translator{ctx: ctx, env: env}
	for _, p := range dbs {
		if err := ctx.Err(); err != nil {
			return collect.Batch{}, cur, fmt.Errorf("collect opencode: %w", err)
		}
		fc, err := t.readDB(p, cur.File(p), since)
		if errors.Is(err, fs.ErrNotExist) {
			continue // borrada entre el listado y la lectura
		}
		if err != nil {
			return collect.Batch{}, cur, err
		}
		cur.SetFile(p, fc)
	}
	cur.KeepFiles(func(p string) bool { return slices.Contains(dbs, p) })
	return t.batch, cur, nil
}

// readDB lee una BD desde su cursor y devuelve el siguiente.
func (t *translator) readDB(path string, prev collect.FileCursor, since time.Time) (collect.FileCursor, error) {
	id, err := collect.FileIdentity(path)
	if err != nil {
		return prev, err
	}
	var st dbState
	if prev.ID == id && len(prev.State) > 0 {
		if err := json.Unmarshal(prev.State, &st); err != nil {
			st = dbState{} // estado ilegible: se relee desde since (el servidor deduplica)
		}
	}
	db, err := open(path)
	if err != nil {
		return prev, err
	}
	defer func() { _ = db.Close() }()
	sh, err := readShape(t.ctx, db)
	if err != nil {
		return prev, err
	}
	if sh.empty {
		return collect.FileCursor{ID: id}, nil // recién creada, sin tablas aún
	}
	if err := sh.check(); err != nil {
		return prev, err
	}
	from := since
	if st.Updated > 0 {
		if w := time.UnixMilli(st.Updated).Add(-Window); w.After(from) {
			from = w
		}
	}
	rows, err := t.query(db, sh, from)
	if err != nil {
		return prev, err
	}
	next := st
	for i := range rows {
		r := &rows[i]
		if r.updated < st.Updated || (r.updated == st.Updated && slices.Contains(st.IDs, r.id)) {
			continue // ya leída en una pasada anterior
		}
		t.translate(r)
		switch {
		case r.updated > next.Updated:
			next = dbState{Updated: r.updated, IDs: []string{r.id}}
		case r.updated == next.Updated && !slices.Contains(next.IDs, r.id):
			next.IDs = append(next.IDs, r.id)
		}
	}
	raw, err := json.Marshal(next)
	if err != nil {
		return prev, fmt.Errorf("encode opencode cursor: %w", err)
	}
	return collect.FileCursor{ID: id, State: raw}, nil
}
