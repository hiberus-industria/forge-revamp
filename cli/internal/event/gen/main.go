// Command gen genera los tipos Go del contrato UsageEvent v1 a partir de
// contracts/usage-event.v1.schema.json (fuente de verdad) y copia el schema
// junto a ellos para que event.Validate lo embeba. Se lanza con `go generate`
// desde cli/internal/event (o `make gen`).
package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
)

const (
	schemaRel = "../../../contracts/usage-event.v1.schema.json"
	schemaID  = "https://forge.devhi.com.es/contracts/usage-event.v1.schema.json"
	typesOut  = "usage_event.gen.go"
	schemaOut = "usage-event.v1.schema.json"
)

// go-jsonschema declara MarshalJSON con receptor puntero en los enums nulables:
// al serializar un valor (no un puntero) saldría {"Value": …}. Con receptor
// valor funciona en los dos casos.
var ptrMarshal = regexp.MustCompile(`(?m)^func \(j \*(\w+)\) MarshalJSON\(\)`)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "gen:", err)
		os.Exit(1)
	}
}

func run() error {
	schema, err := filepath.Abs(schemaRel)
	if err != nil {
		return fmt.Errorf("resolve schema path: %w", err)
	}
	cmd := exec.Command("go", "tool", "go-jsonschema",
		"--package", "event",
		"--struct-name-from-title",
		"--tags", "json",
		"--capitalization", "ID,URL,API,USD",
		"--schema-root-type", schemaID+"=UsageEvent",
		"--output", typesOut,
		schema,
	)
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("go-jsonschema: %w", err)
	}

	code, err := os.ReadFile(typesOut)
	if err != nil {
		return fmt.Errorf("read generated types: %w", err)
	}
	code = ptrMarshal.ReplaceAll(code, []byte("func (j $1) MarshalJSON()"))
	if err := os.WriteFile(typesOut, code, 0o644); err != nil {
		return fmt.Errorf("write generated types: %w", err)
	}

	raw, err := os.ReadFile(schema)
	if err != nil {
		return fmt.Errorf("read schema: %w", err)
	}
	if err := os.WriteFile(schemaOut, raw, 0o644); err != nil {
		return fmt.Errorf("copy schema: %w", err)
	}
	return nil
}
