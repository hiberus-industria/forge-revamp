package event

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"sync"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

// schemaJSON es una copia de contracts/usage-event.v1.schema.json que deja
// `go generate` (no editar a mano).
//
//go:embed usage-event.v1.schema.json
var schemaJSON []byte

var compiled = sync.OnceValues(func() (*jsonschema.Schema, error) {
	doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(schemaJSON))
	if err != nil {
		return nil, fmt.Errorf("parse embedded schema: %w", err)
	}
	c := jsonschema.NewCompiler()
	c.AssertFormat()
	const url = "usage-event.v1.schema.json"
	if err := c.AddResource(url, doc); err != nil {
		return nil, fmt.Errorf("add embedded schema: %w", err)
	}
	s, err := c.Compile(url)
	if err != nil {
		return nil, fmt.Errorf("compile embedded schema: %w", err)
	}
	return s, nil
})

// ValidateJSON comprueba un evento serializado contra el schema del contrato,
// con las mismas reglas que el servidor (formatos incluidos). Los campos
// desconocidos se aceptan (D112).
func ValidateJSON(raw []byte) error {
	s, err := compiled()
	if err != nil {
		return err
	}
	doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(raw))
	if err != nil {
		return fmt.Errorf("parse event: %w", err)
	}
	if err := s.Validate(doc); err != nil {
		return fmt.Errorf("event does not match usage-event.v1: %w", err)
	}
	return nil
}

// Validate serializa el evento y lo valida contra el schema. El recolector lo
// usa antes de encolar: un evento que no pasa es un registro malformado (D104).
func (e *UsageEvent) Validate() error {
	raw, err := json.Marshal(e)
	if err != nil {
		return fmt.Errorf("marshal event: %w", err)
	}
	return ValidateJSON(raw)
}
