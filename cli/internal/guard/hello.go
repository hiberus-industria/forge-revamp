package guard

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
)

// Hello es la primera línea que escribe el receptor en su salida, en JSON. La puede
// leer un guardián de otra versión, y es lo único que hablan: solo se amplía.
type Hello struct {
	// Addr es donde atiende.
	Addr string `json:"addr"`
	// Guard es la revisión del guardián que trae su binario: así el que está en marcha
	// sabe si se ha instalado otro.
	Guard string `json:"guard"`
}

// SayHello es con lo que un receptor avisa al guardián de que ya atiende.
func SayHello(w io.Writer) func(addr string) error {
	return func(addr string) error {
		b, err := json.Marshal(Hello{Addr: addr, Guard: Revision})
		if err != nil {
			return fmt.Errorf("encode hello: %w", err)
		}
		if _, err := w.Write(append(b, '\n')); err != nil {
			return fmt.Errorf("say hello: %w", err)
		}
		return nil
	}
}

// greeting lee la salida del receptor: la primera línea es el saludo; el resto no
// importa.
type greeting struct {
	heard func(Hello)
	buf   []byte
	done  bool
}

func (g *greeting) Write(p []byte) (int, error) {
	if g.done {
		return len(p), nil
	}
	g.buf = append(g.buf, p...)
	if line, _, ok := bytes.Cut(g.buf, []byte("\n")); ok {
		var h Hello
		if json.Unmarshal(line, &h) == nil && h.Addr != "" {
			g.heard(h)
		}
		g.done, g.buf = true, nil
	}
	return len(p), nil
}
