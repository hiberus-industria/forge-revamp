// Package hook es lo que ejecutan los hooks de las herramientas (forge hook): dice al
// receptor en qué carpeta trabaja una sesión (12-telemetry.md § Carpeta, repo y rama).
// No puede molestar a la herramienta: un fallo se calla y todo tiene un plazo.
package hook

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
	"github.com/hiberus-industria/forge/cli/internal/translate/signals"
)

const (
	// maxInput es lo que se lee de la entrada: mucho más de lo que ocupa un aviso.
	maxInput = 1 << 20
	// retryEvery es cada cuánto se repite el envío si nadie atiende el puerto.
	retryEvery = 100 * time.Millisecond
)

// input es lo único que se mira de lo que recibe un hook. Lo demás, que puede ser
// texto de la persona, ni se decodifica (D4).
type input struct {
	Session string `json:"session_id"`
	Agent   string `json:"agent_id"`
	Folder  string `json:"cwd"`
	// Copilot.
	CopilotSession string `json:"sessionId"`
	Parent         string `json:"parentAgentId"`
	// Transcript no sale de aquí: solo se mira si nombra a Parent.
	Transcript string `json:"transcriptPath"`
}

// session es la sesión del aviso; vacía, el aviso no vale. En el de un subagente de
// Copilot, sessionId no sale en ninguna señal: la sesión es la de quien lo lanzó. Si a ese
// lo lanzó otro subagente, tampoco es una sesión, y se nota en que la ruta del transcript,
// que es la de la sesión, no lo nombra: vale el aviso de quien los lanzó, que llega después.
func (i input) session() string {
	switch {
	case i.Parent == "":
		return cmp.Or(i.Session, i.CopilotSession)
	case i.Transcript != "" && !strings.Contains(i.Transcript, i.Parent):
		return ""
	}
	return i.Parent
}

// Read lee el aviso del hook name, que saltó en at. Con el nombre basta para saber de
// qué herramienta es; uno que no está en la lista blanca ni se lee.
func Read(name string, in io.Reader, at time.Time) (signals.Notice, bool) {
	tools := signals.Tools()
	if _, ok := signals.SourceOf(tools, name); !ok {
		return signals.Notice{}, false
	}
	var i input
	if err := json.NewDecoder(io.LimitReader(in, maxInput)).Decode(&i); err != nil {
		return signals.Notice{}, false
	}
	n := signals.Notice{Hook: name, Session: i.session(), Agent: i.Agent, Folder: i.Folder, At: at.UTC()}
	_, ok := signals.Folder(tools, n)
	return n, ok
}

// Send manda el aviso al receptor de este equipo. Mientras nadie atienda el puerto,
// repite hasta que se acaba ctx: puede estar relevándose.
func Send(ctx context.Context, port int, n signals.Notice) error {
	body, err := json.Marshal(n)
	if err != nil {
		return fmt.Errorf("encode notice: %w", err)
	}
	url := "http://" + net.JoinHostPort("127.0.0.1", strconv.Itoa(port)) + "/v1/folder"
	// Sin el proxy del entorno: es este mismo equipo.
	client := http.Client{Transport: &http.Transport{DisableKeepAlives: true}}
	for {
		again, err := send(ctx, &client, url, body)
		if err == nil || !again {
			return err
		}
		select {
		case <-ctx.Done():
			return err
		case <-time.After(retryEvery):
		}
	}
}

func send(ctx context.Context, client *http.Client, url string, body []byte) (again bool, err error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return false, fmt.Errorf("build notice: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := client.Do(req)
	if err != nil {
		return true, fmt.Errorf("send notice: %w", err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return res.StatusCode >= http.StatusInternalServerError, fmt.Errorf("send notice: %s", res.Status)
	}
	return false, nil
}

// timeout son los segundos tras los que la herramienta corta el hook: más de lo que tarda
// forge hook en rendirse.
const timeout = 5

// ClaudeCode es la clave hooks de los ajustes de Claude Code, con exe como binario de
// Forge: un aviso al abrir una sesión, al cambiar de carpeta y al lanzar un subagente.
// Con args, Claude Code lanza el binario sin shell: la misma orden no vale en todos,
// porque en un Windows sin Git Bash la pasa a PowerShell.
func ClaudeCode(exe string) map[string]any {
	return each("claude_code", func(name string) any {
		return map[string]any{"hooks": []any{map[string]any{
			"type": "command", "command": exe, "args": []string{"hook", name}, "timeout": timeout,
		}}}
	})
}

// Copilot es un fichero de hooks de Copilot, que leen la terminal y su agente de VS Code:
// un aviso al acabar cada respuesta y otro al cerrar la sesión. Van con bash o PowerShell,
// según el sistema: solo la terminal sabe lanzar el binario sin shell (exec). En PowerShell
// la entrada la hereda el binario: pasársela por una tubería estropea las tildes.
//
// PowerShell cierra el texto también con una comilla tipográfica, que Windows admite en el
// nombre de una carpeta: se doblan todas.
func Copilot(exe string) map[string]any {
	double := strings.NewReplacer("'", "''", "\u2018", "\u2018\u2018", "\u2019", "\u2019\u2019", "\u201a", "\u201a\u201a", "\u201b", "\u201b\u201b")
	return map[string]any{"version": 1, "hooks": each("copilot", func(name string) any {
		return map[string]any{
			"type": "command", "timeoutSec": timeout,
			"bash":       textfile.ShellQuote(exe) + " hook " + name,
			"powershell": "& '" + double.Replace(exe) + "' hook " + name,
		}
	})}
}

// each es la definición de cada hook de una herramienta, por su nombre.
func each(source string, define func(name string) any) map[string]any {
	out := map[string]any{}
	for _, t := range signals.Tools() {
		if t.Source != source {
			continue
		}
		for _, name := range t.Hooks {
			out[name] = []any{define(name)}
		}
	}
	return out
}
