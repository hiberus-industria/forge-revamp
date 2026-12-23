package main

import (
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

// El puerto tiene que sobrevivir a varios receptores muertos seguidos: el segundo relevo es el que fallaba en Windows.
func TestGuardSurvivesDeadReceivers(t *testing.T) {
	dir := t.TempDir()
	bin, out := filepath.Join(dir, "rx"), filepath.Join(dir, "out")
	if runtime.GOOS == "windows" {
		bin += ".exe"
	}
	if b, err := exec.Command("go", "build", "-o", bin, ".").CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, b)
	}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := l.Addr().String()
	_ = l.Close()
	g := exec.Command(bin, "guard", out, addr[strings.LastIndex(addr, ":")+1:])
	g.Stderr = os.Stderr
	if err := g.Start(); err != nil {
		t.Fatal(err)
	}
	pid := func(not int) int {
		for i := 0; i < 250; i++ {
			b, _ := os.ReadFile(out + ".pid")
			if n, _ := strconv.Atoi(string(b)); n != 0 && n != not {
				return n
			}
			time.Sleep(20 * time.Millisecond)
		}
		t.Fatal("no arranca ningún receptor nuevo")
		return 0
	}
	kill := func(n int) {
		if p, err := os.FindProcess(n); err == nil {
			_ = p.Kill()
		}
	}
	client := &http.Client{Timeout: 10 * time.Second}
	last := 0
	for i := 0; i < 6; i++ {
		last = pid(last)
		kill(last) // el mensaje siguiente sale sin nadie atendiendo
		r, err := client.Post("http://"+addr+"/v1/logs", "application/json", strings.NewReader("{}"))
		if err != nil {
			t.Fatalf("relevo %d: %v", i+1, err)
		}
		_ = r.Body.Close()
		if r.StatusCode != http.StatusOK {
			t.Fatalf("relevo %d: %d", i+1, r.StatusCode)
		}
	}
	_ = os.WriteFile(out+".stop", nil, 0o600)
	kill(pid(last))
	_ = g.Wait()
	b, _ := os.ReadFile(out)
	if n := strings.Count(string(b), "\n"); n != 6 {
		t.Fatalf("%d mensajes guardados, se esperaban 6", n)
	}
}
