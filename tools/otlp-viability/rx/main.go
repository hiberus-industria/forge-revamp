// Receptor OTLP mínimo para validar la viabilidad: guarda cada petición en disco y nada más.
//
//	rx launchd out          puerto heredado de launchd (inetdCompatibility, fd 0)
//	rx systemd out          puerto heredado de systemd (LISTEN_FDS, fd 3)
//	rx own out port         abre el puerto él mismo
//	rx guard out port       abre el puerto, se lo presta a un hijo (`inherit`) y lo relanza en cuanto muere:
//	                        lo que hacen launchd y systemd, para Windows y para WSL sin systemd
//
// Si existe out.delay, espera esos segundos antes de atender: simula un arranque lento.
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

const token = "forge-probe-token"

func main() {
	mode, out := os.Args[1], os.Args[2]
	if mode == "guard" {
		guard(out, os.Args[3])
		return
	}
	var l net.Listener
	var err error
	switch mode {
	case "launchd":
		l, err = net.FileListener(os.NewFile(0, "launchd"))
	case "systemd":
		l, err = net.FileListener(os.NewFile(3, "systemd"))
	case "inherit":
		h, _ := strconv.ParseUint(os.Args[3], 10, 64)
		l, err = net.FileListener(os.NewFile(uintptr(h), "guard"))
	default:
		l, err = net.Listen("tcp", "127.0.0.1:"+os.Args[3])
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		time.Sleep(200 * time.Millisecond)
		os.Exit(1)
	}
	if b, err := os.ReadFile(out + ".delay"); err == nil {
		n, _ := strconv.Atoi(strings.TrimSpace(string(b)))
		time.Sleep(time.Duration(n) * time.Second)
	}
	_ = os.WriteFile(out+".pid", []byte(strconv.Itoa(os.Getpid())), 0o600)
	var mu sync.Mutex
	h := func(w http.ResponseWriter, r *http.Request) {
		b, err := io.ReadAll(r.Body)
		if err != nil || !json.Valid(b) {
			fmt.Fprintf(os.Stderr, "petición cortada: %s, %d de %d bytes, %v\n", r.URL.Path, len(b), r.ContentLength, err)
			http.Error(w, "bad body", http.StatusBadRequest)
			return
		}
		line, _ := json.Marshal(map[string]any{"pid": os.Getpid(), "token": r.Header.Get("x-forge-token") == token, "body": json.RawMessage(b)})
		mu.Lock()
		defer mu.Unlock()
		f, err := os.OpenFile(out, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
		if err == nil {
			_, err = f.Write(append(line, '\n'))
			_ = f.Sync()
			_ = f.Close()
		}
		if err != nil {
			http.Error(w, "journal", http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte("{}"))
	}
	srv := &http.Server{Handler: http.HandlerFunc(h), ReadHeaderTimeout: 10 * time.Second}
	// Sin conexiones persistentes: una conexión reutilizada con un receptor muerto falla en el envío siguiente.
	srv.SetKeepAlivesEnabled(os.Getenv("RX_KEEPALIVE") == "1")
	_ = srv.Serve(l)
}

// guard conserva el puerto abierto mientras el hijo no está: las conexiones esperan en la cola del sistema.
func guard(out, port string) {
	l, err := net.Listen("tcp", "127.0.0.1:"+port)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	for {
		f, err := l.(*net.TCPListener).File()
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		if c, err := child(out, f); err != nil {
			fmt.Fprintln(os.Stderr, "prestar el puerto:", err)
		} else {
			c.Stderr = os.Stderr
			_ = c.Run()
		}
		_ = f.Close()
		if _, err := os.Stat(out + ".stop"); err == nil {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
}
