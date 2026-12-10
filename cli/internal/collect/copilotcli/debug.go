package copilotcli

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/fixture"
	"github.com/hiberus-industria/forge/cli/internal/collect/schema"
)

// Schema vuelca la estructura de la BD sin ningún valor (forge debug schema,
// D104): tablas, columnas y recuentos.
func (c *Collector) Schema(ctx context.Context, env collect.Env) ([]schema.Source, error) {
	p := database(env)
	if p == "" {
		return nil, nil
	}
	src, err := schema.SQLite(ctx, p, "copilot/"+dbName, nil)
	if err != nil {
		return nil, err
	}
	return []schema.Source{src}, nil
}

// fixtureSchema son las tablas mínimas que lee el recolector: ni summary ni
// repository de sessions, ni token_details_json, ni tablas con texto.
const fixtureSchema = `CREATE TABLE schema_version (version INTEGER NOT NULL);
CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, branch TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, model TEXT NOT NULL,
  input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER,
  total_nano_aiu INTEGER, duration_ms INTEGER, initiator TEXT, reasoning_effort TEXT, created_at TEXT);
`

// Fixtures escribe session-store.sql con las tablas que lee el recolector,
// ids de sesión, rutas y ramas seudonimizados. sqlite3 session-store.db <
// session-store.sql da una BD que el recolector lee.
func (c *Collector) Fixtures(ctx context.Context, env collect.Env, dir string) ([]string, error) {
	p := database(env)
	if p == "" {
		return nil, nil
	}
	dst := filepath.Join(dir, "session-store.sql")
	if err := writeFixture(ctx, p, dst); err != nil {
		return nil, err
	}
	return []string{dst}, nil
}

func writeFixture(ctx context.Context, src, dst string) (err error) {
	db, err := open(src)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, db.Close()) }()
	sh, err := readShape(ctx, db)
	if err != nil {
		return err
	}
	var b strings.Builder
	b.WriteString(fixtureSchema)
	if sh.cols["schema_version"]["version"] {
		var v sql.NullInt64
		if err := db.QueryRowContext(ctx, "SELECT max(version) FROM schema_version").Scan(&v); err != nil {
			return fmt.Errorf("read schema version: %w", err)
		}
		if v.Valid {
			fmt.Fprintf(&b, "INSERT INTO schema_version VALUES (%d);\n", v.Int64)
		}
	}
	if !sh.empty && !sh.legacy {
		if err := sh.check(); err != nil {
			return err
		}
		if err := dumpSessions(ctx, db, sh, &b); err != nil {
			return err
		}
		if err := dumpUsage(ctx, db, sh, &b); err != nil {
			return err
		}
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return fmt.Errorf("create fixture dir: %w", err)
	}
	if err := os.WriteFile(dst, []byte(b.String()), 0o600); err != nil {
		return fmt.Errorf("write fixture: %w", err)
	}
	return nil
}

func dumpSessions(ctx context.Context, db *sql.DB, sh shape, b *strings.Builder) error {
	col := func(c string) string {
		if sh.cols["sessions"][c] {
			return c
		}
		return "NULL"
	}
	rows, err := db.QueryContext(ctx, "SELECT id, cwd, "+col("branch")+", "+col("created_at")+", "+col("updated_at")+
		" FROM sessions ORDER BY id")
	if err != nil {
		return fmt.Errorf("read sessions: %w", err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id, cwd, branch, created, updated sql.NullString
		if err := rows.Scan(&id, &cwd, &branch, &created, &updated); err != nil {
			return fmt.Errorf("scan sessions: %w", err)
		}
		fmt.Fprintf(b, "INSERT INTO sessions VALUES (%s, %s, %s, %s, %s);\n",
			pseudo(id), pseudo(cwd), pseudo(branch), lit(created), lit(updated))
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("iterate sessions: %w", err)
	}
	return nil
}

func dumpUsage(ctx context.Context, db *sql.DB, sh shape, b *strings.Builder) error {
	rows, err := db.QueryContext(ctx, strings.Replace(usageQuery(sh), "WHERE e.id > ?", "WHERE e.id > 0", 1))
	if err != nil {
		return fmt.Errorf("read usage: %w", err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id int64
		var session, model, initiator, effort, created, cwd, branch sql.NullString
		var in, out, cr, cw, rs, nano, dur sql.NullInt64
		if err := rows.Scan(&id, &session, &model, &in, &out, &cr, &cw, &rs, &nano, &dur, &initiator, &effort,
			&created, &cwd, &branch); err != nil {
			return fmt.Errorf("scan usage: %w", err)
		}
		fmt.Fprintf(b, "INSERT INTO assistant_usage_events VALUES (%d, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s);\n",
			id, pseudo(session), lit(model), num(in), num(out), num(cr), num(cw), num(rs), num(nano), num(dur),
			lit(initiator), lit(effort), lit(created))
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("iterate usage: %w", err)
	}
	return nil
}

func lit(s sql.NullString) string {
	if !s.Valid {
		return "NULL"
	}
	return "'" + strings.ReplaceAll(s.String, "'", "''") + "'"
}

func pseudo(s sql.NullString) string {
	if !s.Valid || s.String == "" {
		return lit(s)
	}
	return lit(sql.NullString{String: fixture.Pseudonym(s.String), Valid: true})
}

func num(n sql.NullInt64) string {
	if !n.Valid {
		return "NULL"
	}
	return fmt.Sprint(n.Int64)
}
