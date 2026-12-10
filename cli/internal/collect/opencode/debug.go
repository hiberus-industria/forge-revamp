package opencode

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/fixture"
	"github.com/hiberus-industria/forge/cli/internal/collect/schema"
)

// Schema vuelca la estructura de cada BD sin ningún valor (forge debug
// schema, D104): tablas, columnas, recuentos y claves de data.
func (c *Collector) Schema(ctx context.Context, env collect.Env) ([]schema.Source, error) {
	var out []schema.Source
	for _, p := range databases(env) {
		src, err := schema.SQLite(ctx, p, "opencode/"+filepath.Base(p),
			map[string][]string{"session_message": {"data"}, "message": {"data"}})
		if err != nil {
			return nil, err
		}
		out = append(out, src)
	}
	return out, nil
}

// Lista blanca de data en forge debug fixtures: lo que lee el recolector y
// poco más (finish ayuda a revisar llamadas con error). Nunca $.content,
// $.summary (el resumen de la compactación en v2 y de la sesión en v1),
// $.text ni $.error.
var (
	v2Rules = fixture.Rules{Keep: []string{
		"model.providerID", "model.id", "model.variant",
		"tokens.input", "tokens.output", "tokens.reasoning", "tokens.cache.read", "tokens.cache.write",
		"cost", "time.created", "time.completed", "status", "finish",
	}}
	v1Rules = fixture.Rules{Keep: []string{
		"role", "providerID", "modelID", "variant", "mode",
		"tokens.input", "tokens.output", "tokens.reasoning", "tokens.cache.read", "tokens.cache.write",
		"cost", "time.created", "time.completed",
	}, Pseudo: []string{"path.cwd"}}
)

// fixtureSchema son las tablas mínimas que lee el recolector.
const fixtureSchema = `CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT NOT NULL, version TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT NOT NULL, version TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
`

// Fixtures escribe, por cada BD, un script SQL (<bd>.sql) con las tablas que
// lee el recolector, ids y rutas seudonimizados y data reducida a la lista
// blanca. sqlite3 opencode.db < opencode.sql da una BD que el recolector lee.
func (c *Collector) Fixtures(ctx context.Context, env collect.Env, dir string) ([]string, error) {
	var out []string
	for _, p := range databases(env) {
		dst := filepath.Join(dir, strings.TrimSuffix(filepath.Base(p), ".db")+".sql")
		if err := writeFixture(ctx, p, dst); err != nil {
			return nil, err
		}
		out = append(out, dst)
	}
	return out, nil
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
	if sh.cols["session_v2"] != nil {
		if err := dumpSessions(ctx, db, &b, "session_v2"); err != nil {
			return err
		}
		if err := dumpMessages(ctx, db, &b, "session_message",
			"SELECT id, session_id, type, seq, time_created, time_updated, data FROM session_message ORDER BY session_id, seq",
			v2Rules); err != nil {
			return err
		}
	}
	if sh.cols["session"] != nil {
		if err := dumpSessions(ctx, db, &b, "session"); err != nil {
			return err
		}
		if err := dumpMessages(ctx, db, &b, "message",
			"SELECT id, session_id, NULL, NULL, time_created, time_updated, data FROM message ORDER BY session_id, time_created, id",
			v1Rules); err != nil {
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

func dumpSessions(ctx context.Context, db *sql.DB, b *strings.Builder, table string) error {
	rows, err := db.QueryContext(ctx, "SELECT id, parent_id, directory, version, time_created FROM "+table+" ORDER BY time_created, id")
	if err != nil {
		return fmt.Errorf("read %s: %w", table, err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id, dir, version sql.NullString
		var parent sql.NullString
		var created int64
		if err := rows.Scan(&id, &parent, &dir, &version, &created); err != nil {
			return fmt.Errorf("scan %s: %w", table, err)
		}
		fmt.Fprintf(b, "INSERT INTO %s VALUES (%s, %s, %s, %s, %d);\n", table,
			quote(fixture.Pseudonym(id.String)), pseudoOrNull(parent), quote(fixture.Pseudonym(dir.String)),
			quote(version.String), created)
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("iterate %s: %w", table, err)
	}
	return nil
}

func dumpMessages(ctx context.Context, db *sql.DB, b *strings.Builder, table, query string, rules fixture.Rules) error {
	rows, err := db.QueryContext(ctx, query)
	if err != nil {
		return fmt.Errorf("read %s: %w", table, err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id, session, typ, data sql.NullString
		var seq sql.NullInt64
		var created, updated int64
		if err := rows.Scan(&id, &session, &typ, &seq, &created, &updated, &data); err != nil {
			return fmt.Errorf("scan %s: %w", table, err)
		}
		var obj map[string]any
		if json.Unmarshal([]byte(data.String), &obj) != nil {
			obj = map[string]any{}
		}
		raw, err := json.Marshal(rules.Project(obj))
		if err != nil {
			return fmt.Errorf("encode fixture data: %w", err)
		}
		if typ.Valid {
			fmt.Fprintf(b, "INSERT INTO %s VALUES (%s, %s, %s, %d, %d, %d, %s);\n", table,
				quote(fixture.Pseudonym(id.String)), quote(fixture.Pseudonym(session.String)),
				quote(typ.String), seq.Int64, created, updated, quote(string(raw)))
		} else {
			fmt.Fprintf(b, "INSERT INTO %s VALUES (%s, %s, %d, %d, %s);\n", table,
				quote(fixture.Pseudonym(id.String)), quote(fixture.Pseudonym(session.String)),
				created, updated, quote(string(raw)))
		}
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("iterate %s: %w", table, err)
	}
	return nil
}

func quote(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }

func pseudoOrNull(s sql.NullString) string {
	if !s.Valid || s.String == "" {
		return "NULL"
	}
	return quote(fixture.Pseudonym(s.String))
}
