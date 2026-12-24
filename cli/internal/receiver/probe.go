package receiver

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"time"
)

// Por qué el puerto no atiende.
var (
	// ErrClosed: nadie lo tiene abierto.
	ErrClosed = errors.New("nobody listens on the telemetry port")
	// ErrTaken: lo tiene otro programa, o el Forge de otra carpeta.
	ErrTaken = errors.New("another program owns the telemetry port")
	// ErrSilent: alguien acepta la conexión y no contesta, o contesta el guardián que
	// no tiene receptor. Es lo que se ve si el receptor no arranca.
	ErrSilent = errors.New("the telemetry port does not answer")
	// ErrNotWritable: es este Forge, y no puede escribir en el diario.
	ErrNotWritable = errors.New("the receiver cannot write its journal")
)

// probeTimeout es lo que se espera la respuesta: más de lo que tarda en volver.
const probeTimeout = 3 * time.Second

// Probe comprueba que el puerto atiende: que contesta el receptor del ~/forge con
// ese id y que puede escribir (nil). Aceptar la conexión no basta.
func Probe(ctx context.Context, port int, id string) error {
	ctx, cancel := context.WithTimeout(ctx, probeTimeout)
	defer cancel()
	url := "http://" + net.JoinHostPort("127.0.0.1", strconv.Itoa(port)) + "/healthz"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return fmt.Errorf("build probe: %w", err)
	}
	// Sin el proxy del entorno: es este mismo equipo.
	client := http.Client{Transport: &http.Transport{DisableKeepAlives: true}}
	res, err := client.Do(req)
	var ne net.Error
	var op *net.OpError
	switch {
	case errors.As(err, &ne) && ne.Timeout(), errors.Is(err, io.EOF):
		return ErrSilent
	case errors.As(err, &op): // al conectar, no hay nadie; después, se ha ido
		if op.Op == "dial" {
			return ErrClosed
		}
		return ErrSilent
	case err != nil: // contesta algo que no es HTTP
		return fmt.Errorf("%w: %w", ErrTaken, err)
	}
	defer func() { _ = res.Body.Close() }()
	var h Health
	err = json.NewDecoder(io.LimitReader(res.Body, 1<<10)).Decode(&h)
	if err == nil && h == (Health{}) && res.StatusCode == http.StatusServiceUnavailable {
		return ErrSilent
	}
	if err != nil || h.Forge != id {
		return ErrTaken
	}
	if !h.Writable {
		return ErrNotWritable
	}
	return nil
}
