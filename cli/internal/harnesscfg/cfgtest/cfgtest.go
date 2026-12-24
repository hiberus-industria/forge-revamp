// Package cfgtest genera ficheros de configuración como los de una persona, para los
// tests: con otro sangrado, comentarios, comas finales, CRLF, BOM y claves en cualquier
// orden.
package cfgtest

import (
	"fmt"
	"math/rand/v2"
	"strings"
)

// JSON es un objeto. strict: sin comentarios ni comas finales. keys son claves de primer
// nivel que pueden salir, además de otras cualesquiera; alguna vez, con un valor de otro
// tipo.
func JSON(r *rand.Rand, strict bool, keys ...string) string {
	g := &gen{r: r, strict: strict, eol: "\n", unit: pick(r, "  ", "    ", "\t", "")}
	if r.IntN(4) == 0 {
		g.eol = "\r\n"
	}
	if r.IntN(5) == 0 {
		g.b.WriteString("\ufeff")
	}
	g.gap(0)
	g.object(0, keys)
	g.gap(0)
	return g.b.String()
}

type gen struct {
	r         *rand.Rand
	b         strings.Builder
	strict    bool
	eol, unit string
}

func pick[T any](r *rand.Rand, all ...T) T { return all[r.IntN(len(all))] }

// gap son espacios y comentarios entre dos piezas.
func (g *gen) gap(depth int) {
	for range g.r.IntN(3) {
		switch n := g.r.IntN(6); {
		case n < 2:
			g.b.WriteString(g.eol + strings.Repeat(g.unit, depth))
		case n == 2:
			g.b.WriteString(" ")
		case g.strict:
		case n == 3:
			g.b.WriteString(pick(g.r, "/* bloque, \"x\": 1 */", "/**/", "/* dos"+g.eol+" líneas */"))
		default:
			g.b.WriteString(pick(g.r, "// línea", "//", `// "env": {}, }`) + g.eol)
		}
	}
}

func (g *gen) object(depth int, keys []string) {
	g.b.WriteString("{")
	names := []string{}
	for range g.r.IntN(5) {
		names = append(names, pick(g.r, append([]string{"a", "b.c", "ñ \\\" \\u00e1", "url"}, keys...)...))
	}
	g.list(depth, len(names), func(i int) {
		g.b.WriteString(`"` + names[i] + `"`)
		g.gap(depth)
		g.b.WriteString(":")
		g.gap(depth)
		if g.r.IntN(3) == 0 && depth < 3 {
			g.object(depth+1, nil)
			return
		}
		g.value(depth + 1)
	})
	g.b.WriteString("}")
}

func (g *gen) list(depth, n int, item func(i int)) {
	for i := range n {
		g.gap(depth + 1)
		item(i)
		g.gap(depth + 1)
		if i < n-1 || !g.strict && g.r.IntN(3) == 0 {
			g.b.WriteString(",")
		}
	}
	g.gap(depth)
}

func (g *gen) value(depth int) {
	if depth < 4 && g.r.IntN(4) == 0 {
		g.b.WriteString("[")
		g.list(depth, g.r.IntN(4), func(int) { g.value(depth + 1) })
		g.b.WriteString("]")
		return
	}
	g.b.WriteString(pick(g.r, "null", "true", "false", "0", "-1.50e3", `""`, `"http://x//y"`, `"C:\\a\\b, }"`, `"/* no */"`))
}

// TOML es un config.toml con las claves dadas de la tabla table, si sale.
func TOML(r *rand.Rand, table string, neutral ...string) string {
	eol := pick(r, "\n", "\n", "\r\n")
	var b strings.Builder
	line := func(s string) { b.WriteString(s + pick(r, "", "", "  ", " # nota") + eol) }
	noise := func() {
		for range r.IntN(3) {
			b.WriteString(pick(r, "", "# comentario ["+table+"]", "  # otro") + eol)
		}
	}
	noise()
	for i := range r.IntN(3) {
		line(fmt.Sprintf("%s%d = %s", pick(r, "", "  ")+"k", i, pick(r, `"v"`, "1", "[1, 2]", `'C:\x'`, "{ a = 1 }")))
		noise()
	}
	tables := []func(){
		func() {
			line(`[projects."/home/ana/a b"]`)
			line(`trust_level = "trusted"`)
		},
		func() {
			line("[mcp_servers.x]")
			line(`args = [`)
			line(`  "a",`)
			line(`]`)
		},
		func() {
			line(pick(r, "["+table+"]", "[ "+table+" ]", `["`+table+`"]`))
			for _, i := range r.Perm(len(neutral))[:r.IntN(len(neutral)+1)] {
				line(neutral[i])
				noise()
			}
		},
	}
	for _, i := range r.Perm(len(tables))[:r.IntN(len(tables)+1)] {
		tables[i]()
		noise()
	}
	out := b.String()
	if r.IntN(3) == 0 {
		out = strings.TrimRight(out, "\r\n")
	}
	return out
}
