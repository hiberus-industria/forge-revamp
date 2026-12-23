// Receptor OTLP mínimo para validar la viabilidad: guarda cada petición en disco y nada más.
//
//	rx launchd out          puerto heredado de launchd (inetdCompatibility, fd 0)
//	rx systemd out          puerto heredado de systemd (LISTEN_FDS, fd 3)
//	rx own out port         abre el puerto él mismo
//	rx guard out port       recibe él, se lo pasa a un hijo (`serve`) y reintenta hasta que lo guarda; relanza
//	                        al hijo en cuanto muere. Para Windows y para WSL sin systemd
//
// Si existe out.delay, espera esos segundos antes de atender: simula un arranque lento.
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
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
	case "serve":
		l, err = nil, nil // se abre después de la espera, en un puerto libre que anuncia por la salida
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
	if mode == "serve" {
		if l, err = net.Listen("tcp", "127.0.0.1:0"); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		fmt.Println(l.Addr())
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

// guard no interpreta nada: acepta al instante, tiene la petición en memoria y la entrega al hijo cuando está.
func guard(out, port string) {
	l, err := net.Listen("tcp", "127.0.0.1:"+port)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	var addr atomic.Value
	addr.Store("")
	client := &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{DisableKeepAlives: true}}
	deliver := func(path string, header http.Header, body []byte, done chan<- int) {
		for ; ; time.Sleep(20 * time.Millisecond) {
			a := addr.Load().(string)
			if a == "" {
				continue
			}
			r, err := http.NewRequest(http.MethodPost, "http://"+a+path, bytes.NewReader(body))
			if err != nil {
				done <- http.StatusBadRequest
				return
			}
			r.Header = header
			if res, err := client.Do(r); err == nil {
				_ = res.Body.Close()
				if res.StatusCode < http.StatusInternalServerError {
					done <- res.StatusCode
					return
				}
			}
		}
	}
	h := func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 32<<20))
		if err != nil {
			fmt.Fprintln(os.Stderr, "petición cortada:", err)
			http.Error(w, "bad body", http.StatusBadRequest)
			return
		}
		done, code := make(chan int, 1), http.StatusOK
		go deliver(r.URL.Path, r.Header.Clone(), body, done)
		select {
		case code = <-done:
		case <-time.After(time.Second): // sigue en memoria: la herramienta no espera a que vuelva el receptor
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(code)
		_, _ = w.Write([]byte("{}"))
	}
	srv := &http.Server{Handler: http.HandlerFunc(h), ReadHeaderTimeout: 10 * time.Second}
	srv.SetKeepAlivesEnabled(false)
	go func() { _ = srv.Serve(l) }()
	for {
		c := exec.Command(os.Args[0], "serve", out)
		c.Stderr = os.Stderr
		if p, err := c.StdoutPipe(); err == nil && c.Start() == nil {
			if line, err := bufio.NewReader(p).ReadString('\n'); err == nil {
				addr.Store(strings.TrimSpace(line))
			}
			_ = c.Wait()
			addr.Store("")
		}
		if _, err := os.Stat(out + ".stop"); err == nil {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
}
