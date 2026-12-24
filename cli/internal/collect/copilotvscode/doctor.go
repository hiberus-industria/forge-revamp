package copilotvscode

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/vscode"
)

// Umbrales de forge doctor para VS Code (08 § Comandos, D30, D76).
const (
	// MaxFileSize: a partir de aquí doctor avisa (el fichero solo crece si el
	// recolector está en pausa o tuvo errores, D104).
	MaxFileSize = 200 << 20
	// staleSlack es lo que puede ir el fichero por detrás de la última
	// sesión de chat sin que se avise (VS Code escribe al terminar cada
	// llamada; la sesión se guarda también al abrirla o renombrarla).
	staleSlack = 10 * time.Minute
	// remoteRecent es la ventana en la que un workspace ssh-remote con chat
	// cuenta para el aviso de D76.
	remoteRecent = 30 * 24 * time.Hour
)

// targets son los ficheros de configuración de VS Code de este equipo.
type targets struct {
	settings  string // settings.json de usuario; "" si VS Code no está
	serverEnv string // ~/.vscode-server/server-env-setup (WSL); "" si no aplica
}

func (c *Collector) targets(env collect.Env) targets {
	var t targets
	p := vscode.SettingsPath(env.GOOS, env.UserHome, env.Getenv)
	if isDir(filepath.Dir(p)) {
		t.settings = p
	}
	if p, ok := vscode.ServerEnvSetupPath(env.GOOS, env.UserHome, env.Getenv); ok && isDir(filepath.Dir(p)) {
		t.serverEnv = p
	}
	return t
}

func isDir(p string) bool {
	info, err := os.Stat(p)
	return err == nil && info.IsDir()
}

func (c *Collector) outFile(env collect.Env) string { return vscode.OutFile(env.GOOS, env.ForgeHome) }

// Targets describe lo que Configure cambiaría (collect.Configurer).
func (c *Collector) Targets(env collect.Env) []string {
	t := c.targets(env)
	var out []string
	if t.settings != "" {
		out = append(out, "VS Code: settings de usuario (telemetría de Copilot Chat a ~/forge, sin contenido) — "+t.settings)
	}
	if t.serverEnv != "" {
		out = append(out, "VS Code Remote-WSL: "+t.serverEnv)
	}
	return out
}

// Configure activa la telemetría de Copilot Chat hacia el centro Forge
// (collect.Configurer): settings de usuario y, en WSL, server-env-setup.
func (c *Collector) Configure(env collect.Env) ([]string, error) {
	t := c.targets(env)
	var changed []string
	if t.settings != "" {
		ok, err := vscode.ApplySettings(t.settings, c.outFile(env))
		if err != nil {
			return changed, err
		}
		if ok {
			changed = append(changed, t.settings)
		}
	}
	if t.serverEnv != "" {
		ok, err := vscode.ApplyServerEnv(t.serverEnv, c.outFile(env), env.ForgeExe)
		if err != nil {
			return changed, err
		}
		if ok {
			changed = append(changed, t.serverEnv)
		}
	}
	return changed, nil
}

// Diagnose son las comprobaciones de VS Code de forge doctor (D30, D76).
//
// Con Copilot Chat apagado en VS Code (chat.disableAIFeatures, o la extensión
// sin instalar, desactivada u oculta en todos los perfiles) nadie escribe el
// fichero de telemetría: no se exige y se dice por qué. Los settings se
// siguen comprobando para que llegue el uso si se vuelve a activar.
func (c *Collector) Diagnose(ctx context.Context, env collect.Env) []harnesscfg.Finding {
	t := c.targets(env)
	if t.settings == "" && t.serverEnv == "" {
		return nil // sin VS Code en este equipo
	}
	var out []harnesscfg.Finding
	configured, aiDisabled := true, false
	if t.settings != "" {
		f, agentHost, disabled := settingsFindings(t.settings, c.outFile(env))
		configured = configured && f.Status == harnesscfg.CheckOK
		aiDisabled = disabled
		out = append(out, f)
		if agentHost != nil {
			out = append(out, *agentHost)
		}
	}
	if t.serverEnv != "" {
		f := serverEnvFinding(t.serverEnv, c.outFile(env), env.ForgeExe)
		configured = configured && f.Status == harnesscfg.CheckOK
		out = append(out, f)
	}
	switch {
	case aiDisabled:
		out = append(out, chatOffFinding("Las funciones de IA de VS Code están desactivadas ("+vscode.KeyDisableAIFeatures+"): no hay uso de Copilot que recoger."))
	case c.copilotChatState(ctx, env) == chatOff:
		out = append(out, chatOffFinding("Copilot Chat no está instalado o está desactivado en VS Code: no hay uso que recoger. Si lo activas, Forge lo recogerá sin hacer nada más."))
	case configured:
		out = append(out, c.fileFindings(env)...)
	}
	if f, ok := c.remoteFinding(env); ok {
		out = append(out, f)
	}
	return out
}

const fixConfig = "forge doctor --fix"

// chatOffFinding sustituye a las comprobaciones del fichero de telemetría
// cuando Copilot Chat está apagado en VS Code.
func chatOffFinding(detail string) harnesscfg.Finding {
	return harnesscfg.Finding{ID: "vscode.telemetry_file", Title: "VS Code: fichero de telemetría", Status: harnesscfg.CheckOK, Detail: detail}
}

// settingsFindings comprueba los settings de usuario; disabled dice si
// chat.disableAIFeatures está a true.
func settingsFindings(path, outfile string) (f harnesscfg.Finding, agentHost *harnesscfg.Finding, disabled bool) {
	f = harnesscfg.Finding{ID: "vscode.settings", Title: "VS Code: telemetría de Copilot Chat"}
	st, err := vscode.CheckSettings(path, outfile)
	switch {
	case err != nil:
		f.Status, f.Code = harnesscfg.CheckFail, "settings_unreadable"
		f.Detail = fmt.Sprintf("No se pueden leer los settings de usuario (%s): %v", path, err)
		f.Fix = "Corrige el JSON de los settings de VS Code y vuelve a ejecutar forge doctor --fix"
		return f, nil, false
	case len(st.Missing) > 0 || len(st.Different) > 0:
		f.Status, f.Code, f.Fixable = harnesscfg.CheckFail, "settings_missing", true
		if len(st.Missing) == 0 {
			f.Code = "settings_different"
		}
		f.Detail = "Faltan o cambiaron: " + strings.Join(append(st.Missing, st.Different...), ", ") +
			". Sin ellos no llega el uso de Copilot en VS Code."
		f.Fix = fixConfig
	default:
		f.Status, f.Detail = harnesscfg.CheckOK, "Activa y sin contenido (captureContent=false)."
	}
	if len(st.Forbidden) == 0 {
		return f, nil, st.AIDisabled
	}
	return f, &harnesscfg.Finding{
		ID: "vscode.agent_host", Status: harnesscfg.CheckWarn, Code: "agent_host_enabled",
		Title:  "VS Code: OTEL del Agent Host activado",
		Detail: vscode.KeyAgentHostEnabled + " está a true: duplicaría el uso de Copilot CLI y del agente Claude, que Forge ya lee.",
		Fix:    "Quita " + vscode.KeyAgentHostEnabled + " de los settings de usuario de VS Code",
	}, st.AIDisabled
}

func serverEnvFinding(path, outfile, exe string) harnesscfg.Finding {
	f := harnesscfg.Finding{ID: "vscode.server_env", Title: "VS Code Remote-WSL: server-env-setup"}
	st, err := vscode.CheckServerEnv(path, outfile, exe)
	switch {
	case err != nil:
		f.Status, f.Code = harnesscfg.CheckFail, "server_env_unreadable"
		f.Detail = fmt.Sprintf("No se puede leer %s: %v", path, err)
		f.Fix = "Revisa las marcas del bloque de Forge en ese fichero y ejecuta forge doctor --fix"
	case len(st.Missing) > 0:
		f.Status, f.Code, f.Fixable = harnesscfg.CheckFail, "server_env_missing", true
		f.Detail, f.Fix = "Falta el bloque de Forge: el uso de Copilot en VS Code conectado a esta distro no llega.", fixConfig
	case !st.OK():
		f.Status, f.Code, f.Fixable = harnesscfg.CheckFail, "server_env_different", true
		f.Detail, f.Fix = "El bloque de Forge cambió (otra ruta del binario o editado a mano).", fixConfig
	default:
		f.Status, f.Detail = harnesscfg.CheckOK, "Bloque de Forge presente."
	}
	return f
}

// fileFindings miran el fichero de telemetría: que VS Code escriba en él si
// hay sesiones de chat más nuevas y que no crezca sin límite.
func (c *Collector) fileFindings(env collect.Env) []harnesscfg.Finding {
	p := File(env.ForgeHome)
	info, err := os.Stat(p)
	newest := c.newestChat(env)
	f := harnesscfg.Finding{ID: "vscode.telemetry_file", Title: "VS Code: fichero de telemetría"}
	switch {
	case err != nil && (newest.IsZero() || newest.Before(configuredAt(p))):
		f.Status, f.Detail = harnesscfg.CheckOK, "Aún sin sesiones de chat desde que se configuró Forge: VS Code lo creará al usar Copilot."
	case err != nil:
		f.Status, f.Code = harnesscfg.CheckFail, "telemetry_missing"
		f.Detail = "Hay sesiones de chat pero VS Code no ha escrito " + p + "."
		f.Fix = "Reinicia VS Code para que aplique la configuración"
	case newest.After(info.ModTime().Add(staleSlack)):
		f.Status, f.Code = harnesscfg.CheckWarn, "telemetry_stale"
		f.Detail = "La última sesión de chat (" + newest.Local().Format("02/01 15:04") +
			") es posterior a lo último escrito en el fichero (" + info.ModTime().Local().Format("02/01 15:04") + ")."
		f.Fix = "Reinicia VS Code; si sigue, ejecuta forge doctor --fix"
	default:
		f.Status, f.Detail = harnesscfg.CheckOK, "VS Code escribe en "+p+"."
	}
	out := []harnesscfg.Finding{f}
	if err == nil && info.Size() > MaxFileSize {
		out = append(out, harnesscfg.Finding{
			ID: "vscode.telemetry_size", Status: harnesscfg.CheckWarn, Code: "telemetry_too_large",
			Title:  "VS Code: fichero de telemetría grande",
			Detail: fmt.Sprintf("Ocupa %d MB: Forge no lo vacía mientras su lectura está en pausa o con errores.", info.Size()>>20),
			Fix:    "Mira el estado del recolector de VS Code arriba; si está en pausa, actualiza Forge (forge update)",
		})
	}
	return out
}

// configuredAt aproxima cuándo se configuró Forge en este equipo: la fecha
// de la carpeta del fichero de telemetría (forge setup la crea y solo cambia
// cuando aparece o desaparece el fichero). Las sesiones de chat anteriores no
// pudieron escribirlo. Sin carpeta, el instante cero (todas cuentan).
func configuredAt(file string) time.Time {
	info, err := os.Stat(filepath.Dir(file))
	if err != nil {
		return time.Time{}
	}
	return info.ModTime()
}

// newestChat es la fecha de la sesión de chat guardada más reciente (solo
// la fecha de modificación de los ficheros, sin abrirlos).
func (c *Collector) newestChat(env collect.Env) time.Time {
	roots := storageRoots
	if c.StorageRoots != nil {
		roots = c.StorageRoots
	}
	var newest time.Time
	for _, root := range roots(env) {
		globs := []string{
			filepath.Join(root, "*", "chatSessions", "*"),
			filepath.Join(filepath.Dir(root), "globalStorage", "emptyWindowChatSessions", "*"),
		}
		for _, g := range globs {
			m, _ := filepath.Glob(g)
			for _, p := range m {
				if info, err := os.Stat(p); err == nil && info.ModTime().After(newest) {
					newest = info.ModTime()
				}
			}
		}
	}
	return newest
}

// remoteFinding avisa de workspaces Remote-SSH con chat reciente: su uso se
// ejecuta en el servidor remoto y no se recoge (D76).
func (c *Collector) remoteFinding(env collect.Env) (harnesscfg.Finding, bool) {
	roots := storageRoots
	if c.StorageRoots != nil {
		roots = c.StorageRoots
	}
	since := c.now().Add(-remoteRecent)
	n := 0
	for _, root := range roots(env) {
		dirs, _ := filepath.Glob(filepath.Join(root, "*"))
		for _, d := range dirs {
			if !recentChat(d, since) || !sshRemote(filepath.Join(d, "workspace.json")) {
				continue
			}
			n++
		}
	}
	if n == 0 {
		return harnesscfg.Finding{}, false
	}
	return harnesscfg.Finding{
		ID: "vscode.ssh_remote", Status: harnesscfg.CheckWarn, Code: "ssh_remote_workspaces",
		Title:  "VS Code: workspaces por SSH",
		Detail: fmt.Sprintf("%d workspace(s) Remote-SSH con chat en los últimos 30 días: ese uso se ejecuta en el servidor remoto y Forge no lo recoge.", n),
		Fix:    "Nada que arreglar en este equipo (Remote-SSH queda fuera, D76)",
	}, true
}

func recentChat(dir string, since time.Time) bool {
	m, _ := filepath.Glob(filepath.Join(dir, "chatSessions", "*"))
	for _, p := range m {
		if info, err := os.Stat(p); err == nil && info.ModTime().After(since) {
			return true
		}
	}
	return false
}

// sshRemote dice si un workspace.json apunta a una carpeta Remote-SSH. Solo
// se lee el esquema y la autoridad de la URI.
func sshRemote(path string) bool {
	raw, err := os.ReadFile(path)
	if err != nil {
		return false
	}
	var ws struct {
		Folder    string `json:"folder"`
		Workspace string `json:"workspace"`
	}
	if json.Unmarshal(raw, &ws) != nil {
		return false
	}
	for _, u := range []string{ws.Folder, ws.Workspace} {
		if strings.HasPrefix(u, "vscode-remote://ssh-remote") {
			return true
		}
	}
	return false
}
