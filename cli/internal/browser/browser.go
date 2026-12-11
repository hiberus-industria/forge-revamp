// Package browser abre una URL en el navegador de la persona. Si no puede, no
// pasa nada: quien llama muestra la URL para abrirla a mano.
package browser

import (
	"fmt"
	"os"
	"os/exec"
	"runtime"
)

// Open abre url en el navegador predeterminado.
func Open(url string) error {
	return run(commands(url))
}

// run lanza el primer comando que arranque y no lo espera. Sin contexto a
// propósito: exec.CommandContext mataría al lanzador al volver de aquí, antes
// de que llegue a abrir el navegador.
func run(cmds [][]string) error {
	for _, c := range cmds {
		cmd := exec.Command(c[0], c[1:]...) //nolint:gosec // la URL la da el issuer del servidor de Forge
		if err := cmd.Start(); err == nil {
			go func() { _ = cmd.Wait() }()
			return nil
		}
	}
	return fmt.Errorf("open browser: no opener for %s", runtime.GOOS)
}

func commands(url string) [][]string {
	switch runtime.GOOS {
	case "windows":
		return [][]string{{"rundll32", "url.dll,FileProtocolHandler", url}}
	case "darwin":
		return [][]string{{"open", url}}
	default:
		var out [][]string
		if os.Getenv("WSL_DISTRO_NAME") != "" {
			// WSL: el navegador está en Windows.
			out = append(out, []string{"wslview", url}, []string{"rundll32.exe", "url.dll,FileProtocolHandler", url})
		}
		return append(out, []string{"xdg-open", url})
	}
}
