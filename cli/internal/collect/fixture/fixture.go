// Package fixture ayuda a extraer muestras anonimizadas de las fuentes
// locales para los tests de los recolectores (forge debug fixtures, D104).
// Lista blanca (04 § Principios, 7): de cada registro solo sale lo listado;
// los ids se sustituyen por seudónimos estables.
package fixture

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"strings"
)

// Pseudonym sustituye un valor identificador (sesión, mensaje, ruta) por uno
// estable: el mismo valor da el mismo seudónimo dentro y entre ficheros.
func Pseudonym(v string) string {
	sum := sha256.Sum256([]byte("forge-fixture\x1f" + v))
	return "anon-" + hex.EncodeToString(sum[:8])
}

// Rules dice qué sale de cada registro: Keep son rutas con puntos que se
// copian tal cual (tokens, modelo, tipo de línea, fechas); Pseudo son rutas
// que se copian seudonimizadas (ids). Lo demás no sale.
type Rules struct {
	Keep   []string
	Pseudo []string
}

// Project devuelve solo las rutas permitidas de obj.
func (r Rules) Project(obj map[string]any) map[string]any {
	out := map[string]any{}
	for _, p := range r.Keep {
		if v, ok := get(obj, p); ok {
			set(out, p, v)
		}
	}
	for _, p := range r.Pseudo {
		if v, ok := get(obj, p); ok {
			if s, isStr := v.(string); isStr && s == "" {
				set(out, p, "") // vacío no identifica a nadie y puede tener significado
			} else if isStr {
				set(out, p, Pseudonym(s))
			} else if v == nil {
				set(out, p, nil)
			}
		}
	}
	return out
}

func get(obj map[string]any, path string) (any, bool) {
	var cur any = obj
	for _, k := range strings.Split(path, ".") {
		m, ok := cur.(map[string]any)
		if !ok {
			return nil, false
		}
		if cur, ok = m[k]; !ok {
			return nil, false
		}
	}
	// Solo valores escalares: un objeto entero podría arrastrar contenido.
	switch cur.(type) {
	case map[string]any, []any:
		return nil, false
	}
	return cur, true
}

func set(obj map[string]any, path string, v any) {
	keys := strings.Split(path, ".")
	m := obj
	for _, k := range keys[:len(keys)-1] {
		next, ok := m[k].(map[string]any)
		if !ok {
			next = map[string]any{}
			m[k] = next
		}
		m = next
	}
	m[keys[len(keys)-1]] = v
}

// WriteJSONL escribe los registros, uno por línea.
func WriteJSONL(path string, records []map[string]any) error {
	var b strings.Builder
	for _, r := range records {
		raw, err := json.Marshal(r)
		if err != nil {
			return fmt.Errorf("encode fixture record: %w", err)
		}
		b.Write(raw)
		b.WriteByte('\n')
	}
	if err := os.WriteFile(path, []byte(b.String()), 0o600); err != nil {
		return fmt.Errorf("write fixture: %w", err)
	}
	return nil
}
