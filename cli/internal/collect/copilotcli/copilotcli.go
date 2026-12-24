// Package copilotcli traduce la base de datos local de GitHub Copilot CLI a
// UsageEvent v1 (04 § Copilot CLI, D58, D60, D66, D89, D111).
//
// Fuente: $COPILOT_HOME/session-store.db o ~/.copilot/session-store.db.
// SQLite en WAL: se abre en solo lectura, con busy_timeout y consultas cortas.
// Una fila de assistant_usage_events es una llamada a la API ya terminada
// (también subagentes y compactaciones): se lee por id, sin ventana.
//
// Solo se leen las columnas de una lista blanca (principio 7, D4): nunca las
// tablas turns, checkpoints ni search_index, ni sessions.summary ni
// token_details_json, ni nada de session-state/. ~/.copilot/data.db es de la
// app de escritorio y guarda un token de GitHub: no se abre nunca.
package copilotcli

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sync"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	_ "modernc.org/sqlite" // driver "sqlite"
)

// Kind es el tool.kind de Copilot CLI.
const Kind = "copilot_cli"

// ParserRev es la revisión del parser (D56): se sube si una corrección cambia
// lo que se emite para las mismas filas.
const ParserRev = 1

// HomeEnv cambia la carpeta de datos de Copilot CLI.
const HomeEnv = "COPILOT_HOME"

// dbName es la BD de la CLI dentro de su carpeta.
const dbName = "session-store.db"

// versionTTL es cuánto vale la versión detectada antes de volver a lanzar
// copilot --version (el daemon vive días; la CLI se actualiza sola).
const versionTTL = time.Hour

// tested es el rango de versiones con fixtures o sondas (D104).
var tested = collect.VersionRange{Min: "1.0.117", Max: "1.0.124"}

// VersionFunc devuelve la versión instalada de la CLI ("" si no se sabe).
type VersionFunc func(ctx context.Context, env collect.Env) string

// Collector lee session-store.db.
type Collector struct {
	Range collect.VersionRange
	// Version averigua la versión de la CLI; inyectable en tests.
	Version VersionFunc

	mu        sync.Mutex
	version   string
	versionAt time.Time
}

// New crea el recolector con el rango probado.
func New() *Collector { return &Collector{Range: tested, Version: binaryVersion} }

// Kind identifica al recolector.
func (c *Collector) Kind() string { return Kind }

// Tested es el rango con fixtures.
func (c *Collector) Tested() collect.VersionRange { return c.Range }

// dataDir es la carpeta de datos de la CLI.
func dataDir(env collect.Env) string {
	if d := env.Env(HomeEnv); d != "" {
		return d
	}
	return filepath.Join(env.UserHome, ".copilot")
}

// database es la ruta de la BD, o "" si no existe.
func database(env collect.Env) string {
	p := filepath.Join(dataDir(env), dbName)
	if info, err := os.Stat(p); err == nil && info.Mode().IsRegular() {
		return p
	}
	return ""
}

// open abre la BD en solo lectura, sin bloquear a la CLI (WAL).
func open(path string) (*sql.DB, error) {
	q := url.Values{}
	q.Add("mode", "ro")
	q.Add("_pragma", "query_only(1)")
	q.Add("_pragma", "busy_timeout(5000)")
	db, err := sql.Open("sqlite", "file:"+filepath.ToSlash(path)+"?"+q.Encode())
	if err != nil {
		return nil, fmt.Errorf("open copilot session store: %w", err)
	}
	db.SetMaxOpenConns(1)
	return db, nil
}

// Detect lo da por instalado si existe la BD. La BD no guarda la versión
// (sonda): sale de copilot --version, cacheada una hora.
func (c *Collector) Detect(env collect.Env) harnesscfg.Detection {
	p := database(env)
	if p == "" {
		return harnesscfg.Detection{}
	}
	return harnesscfg.Detection{Installed: true, Version: c.cachedVersion(env), Paths: []string{p}}
}

func (c *Collector) cachedVersion(env collect.Env) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.versionAt.IsZero() || time.Since(c.versionAt) >= versionTTL {
		if c.Version != nil {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			c.version = c.Version(ctx, env)
			cancel()
		}
		c.versionAt = time.Now()
	}
	return c.version
}

// versionRe saca la versión de "GitHub Copilot CLI 1.0.117."
var versionRe = regexp.MustCompile(`(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)`)

// ParseVersion lee la salida de copilot --version.
func ParseVersion(out string) string {
	return versionRe.FindString(out)
}

// binaryVersion lanza copilot --version: el del PATH o el de ~/.local/bin
// (donde lo deja el instalador). Solo su salida de versión, nada más.
func binaryVersion(ctx context.Context, env collect.Env) string {
	bin, err := exec.LookPath("copilot")
	if err != nil {
		name := "copilot"
		if env.GOOS == "windows" {
			name = "copilot.exe"
		}
		bin = filepath.Join(env.UserHome, ".local", "bin", name)
		if _, err := os.Stat(bin); err != nil {
			return ""
		}
	}
	out, err := exec.CommandContext(ctx, bin, "--version").Output() //nolint:gosec // binario de la CLI de Copilot de la persona
	if err != nil {
		return ""
	}
	return ParseVersion(string(out))
}

// Activity mira si alguna sesión se ha actualizado desde since
// (max(sessions.updated_at)), sin leer contenido (D104).
func (c *Collector) Activity(env collect.Env, since time.Time) bool {
	p := database(env)
	if p == "" {
		return false
	}
	db, err := open(p)
	if err != nil {
		return false
	}
	defer func() { _ = db.Close() }()
	ctx := context.Background()
	sh, err := readShape(ctx, db)
	if err != nil || !sh.cols["sessions"]["updated_at"] {
		return false
	}
	var last sql.NullString
	if db.QueryRowContext(ctx, "SELECT max(updated_at) FROM sessions").Scan(&last) != nil || !last.Valid {
		return false
	}
	at, ok := parseTime(last.String)
	return ok && at.After(since)
}

// dbState es lo que se guarda en el cursor (FileCursor.State): el último id
// leído de assistant_usage_events.
type dbState struct {
	LastID int64 `json:"lastId"`
}

// Collect lee las llamadas posteriores al cursor.
func (c *Collector) Collect(ctx context.Context, env collect.Env, cur collect.Cursor, since time.Time) (collect.Batch, collect.Cursor, error) {
	p := database(env)
	if p == "" {
		return collect.Batch{}, cur, collect.FormatError("missing copilot session store")
	}
	t := &translator{ctx: ctx, env: env, toolVersion: c.cachedVersion(env)}
	fc, err := t.readDB(p, cur.File(p), since)
	if errors.Is(err, fs.ErrNotExist) {
		return collect.Batch{}, cur, fmt.Errorf("copilot session store vanished: %w", err)
	}
	if err != nil {
		return collect.Batch{}, cur, err
	}
	cur.SetFile(p, fc)
	cur.KeepFiles(func(path string) bool { return path == p })
	return t.batch, cur, nil
}

// readDB lee la BD desde su cursor y devuelve el siguiente.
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
	if sh.empty || sh.legacy {
		// Recién creada, o de una CLI anterior al registro de uso.
		return collect.FileCursor{ID: id}, nil
	}
	if err := sh.check(); err != nil {
		return prev, err
	}
	var maxID sql.NullInt64
	if err := db.QueryRowContext(t.ctx, "SELECT max(id) FROM assistant_usage_events").Scan(&maxID); err != nil {
		return prev, fmt.Errorf("read copilot usage max id: %w", err)
	}
	if maxID.Int64 < st.LastID {
		st = dbState{} // BD recreada (p. ej. /chronicle reindex): se relee desde since
	}
	rows, err := t.query(db, sh, st.LastID)
	if err != nil {
		return prev, err
	}
	next := st
	for i := range rows {
		r := &rows[i]
		next.LastID = max(next.LastID, r.id)
		t.translate(r, since)
	}
	raw, err := json.Marshal(next)
	if err != nil {
		return prev, fmt.Errorf("encode copilot cursor: %w", err)
	}
	return collect.FileCursor{ID: id, State: raw}, nil
}
