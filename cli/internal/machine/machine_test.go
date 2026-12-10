package machine

import (
	"errors"
	"strings"
	"testing"
)

func TestHashOf(t *testing.T) {
	a, err := HashOf("  ABC-123\n")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := HashOf("abc-123")
	if a != b || len(a) != 64 {
		t.Fatalf("el hash debe normalizar y tener 64 hex: %q %q", a, b)
	}
	if strings.Contains(a, "abc") {
		t.Fatal("el hash no puede contener el id en claro")
	}
	if _, err := HashOf("  "); !errors.Is(err, ErrNoMachineID) {
		t.Fatalf("id vacío: %v", err)
	}
}

func TestHashOfThisMachine(t *testing.T) {
	h, err := Hash()
	if errors.Is(err, ErrNoMachineID) {
		t.Skip("este equipo no tiene id de máquina:", err)
	}
	if err != nil || len(h) != 64 {
		t.Fatalf("Hash() = %q, %v", h, err)
	}
}
