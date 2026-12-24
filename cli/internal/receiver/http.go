package receiver

import (
	"log/slog"
	"net"
	"net/http"
	"sync"
	"time"
)

// HTTPServer atiende el puerto de telemetría, en el receptor y en el guardián: un
// cambio aquí puede exigir subir guard.Revision. Apunta en open las conexiones
// abiertas. Sin conexiones persistentes: una reutilizada con un receptor que acaba de
// morir falla en el envío siguiente.
func HTTPServer(h http.Handler, log *slog.Logger, open *sync.WaitGroup) *http.Server {
	srv := &http.Server{
		Handler: h, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second,
		ErrorLog: slog.NewLogLogger(log.Handler(), slog.LevelWarn),
		ConnState: func(_ net.Conn, st http.ConnState) {
			switch st {
			case http.StateNew:
				open.Add(1)
			case http.StateClosed:
				open.Done()
			}
		},
	}
	srv.SetKeepAlivesEnabled(false)
	return srv
}
