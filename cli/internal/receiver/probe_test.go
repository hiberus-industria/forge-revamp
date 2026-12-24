package receiver

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
)

func TestProbe(t *testing.T) {
	answer := func(code int, body string) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(code)
			_, _ = w.Write([]byte(body))
		}
	}
	for name, tc := range map[string]struct {
		h    http.HandlerFunc
		want error
	}{
		"this Forge":              {answer(200, `{"forge":"abc","writable":true}`), nil},
		"this Forge, disk full":   {answer(503, `{"forge":"abc","writable":false}`), ErrNotWritable},
		"the Forge of another":    {answer(200, `{"forge":"otro","writable":true}`), ErrTaken},
		"another program":         {answer(404, "not found"), ErrTaken},
		"accepts and hangs up":    {func(http.ResponseWriter, *http.Request) { panic(http.ErrAbortHandler) }, ErrSilent},
		"another JSON from other": {answer(200, `[]`), ErrTaken},
	} {
		t.Run(name, func(t *testing.T) {
			srv := httptest.NewServer(tc.h)
			defer srv.Close()
			if err := Probe(context.Background(), portOf(t, srv.Listener), "abc"); !errors.Is(err, tc.want) {
				t.Fatalf("err = %v, want %v", err, tc.want)
			}
		})
	}

	l, err := net.Listen("tcp4", "127.0.0.1:0")
	must(t, err)
	// Alguien tiene el puerto y nadie contesta: el sistema, con el receptor caído.
	ctx, cancel := context.WithTimeout(context.Background(), probeTimeout/10)
	defer cancel()
	if err := Probe(ctx, portOf(t, l), "abc"); !errors.Is(err, ErrSilent) {
		t.Errorf("silent port: %v", err)
	}
	_ = l.Close()
	if err := Probe(context.Background(), portOf(t, l), "abc"); !errors.Is(err, ErrClosed) {
		t.Errorf("closed port: %v", err)
	}
}

func portOf(t *testing.T, l net.Listener) int {
	t.Helper()
	_, p, err := net.SplitHostPort(l.Addr().String())
	must(t, err)
	port, err := strconv.Atoi(p)
	must(t, err)
	return port
}
