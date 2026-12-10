package schema

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"strings"

	_ "modernc.org/sqlite" // driver "sqlite"
)

// SQLite vuelca tablas, columnas y recuentos de una base, en solo lectura.
// jsonColumns ("tabla" → columnas) añade las claves de columnas con JSON.
func SQLite(ctx context.Context, path, label string, jsonColumns map[string][]string) (src Source, err error) {
	q := url.Values{}
	q.Add("mode", "ro")
	q.Add("_pragma", "query_only(1)")
	q.Add("_pragma", "busy_timeout(5000)")
	db, err := sql.Open("sqlite", "file:"+path+"?"+q.Encode())
	if err != nil {
		return Source{}, fmt.Errorf("open source db: %w", err)
	}
	defer func() { err = errors.Join(err, db.Close()) }()

	names, err := tableNames(ctx, db)
	if err != nil {
		return Source{}, err
	}
	src = Source{Label: label, Kind: "sqlite", Files: 1}
	for _, name := range names {
		t, err := table(ctx, db, name, jsonColumns[name])
		if err != nil {
			return Source{}, err
		}
		src.Records += t.Rows
		src.Tables = append(src.Tables, t)
	}
	return src, nil
}

func tableNames(ctx context.Context, db *sql.DB) ([]string, error) {
	rows, err := db.QueryContext(ctx,
		"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
	if err != nil {
		return nil, fmt.Errorf("list tables: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []string
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			return nil, fmt.Errorf("scan table name: %w", err)
		}
		out = append(out, n)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate tables: %w", err)
	}
	return out, nil
}

func quoteIdent(s string) string { return `"` + strings.ReplaceAll(s, `"`, `""`) + `"` }

func table(ctx context.Context, db *sql.DB, name string, jsonCols []string) (Table, error) {
	t := Table{Name: name}
	rows, err := db.QueryContext(ctx, "SELECT name, type FROM pragma_table_info(?) ORDER BY cid", name)
	if err != nil {
		return t, fmt.Errorf("read columns of %s: %w", name, err)
	}
	cols := map[string]bool{}
	for rows.Next() {
		var c Column
		if err := rows.Scan(&c.Name, &c.Type); err != nil {
			_ = rows.Close()
			return t, fmt.Errorf("scan column of %s: %w", name, err)
		}
		cols[c.Name] = true
		t.Columns = append(t.Columns, c)
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil {
		return t, fmt.Errorf("iterate columns of %s: %w", name, err)
	}
	if err := db.QueryRowContext(ctx, "SELECT count(*) FROM "+quoteIdent(name)).Scan(&t.Rows); err != nil {
		return t, fmt.Errorf("count rows of %s: %w", name, err)
	}
	sh := shape{}
	for _, col := range jsonCols {
		if !cols[col] {
			continue // la columna que falta ya se ve en Columns
		}
		if err := jsonShape(ctx, db, name, col, sh); err != nil {
			return t, err
		}
	}
	t.JSON = sh.fields()
	if len(t.JSON) == 0 {
		t.JSON = nil
	}
	return t, nil
}

func jsonShape(ctx context.Context, db *sql.DB, tableName, col string, sh shape) error {
	rows, err := db.QueryContext(ctx, "SELECT "+quoteIdent(col)+" FROM "+quoteIdent(tableName))
	if err != nil {
		return fmt.Errorf("read %s.%s: %w", tableName, col, err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var raw sql.NullString
		if err := rows.Scan(&raw); err != nil {
			return fmt.Errorf("scan %s.%s: %w", tableName, col, err)
		}
		if !raw.Valid {
			sh.add(col, "null")
			continue
		}
		v, err := decode([]byte(raw.String))
		if err != nil {
			sh.add(col, "invalid")
			continue
		}
		sh.walk(col, v)
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("iterate %s.%s: %w", tableName, col, err)
	}
	return nil
}
