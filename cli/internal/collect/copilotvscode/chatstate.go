package copilotvscode

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"

	_ "modernc.org/sqlite" // driver "sqlite"

	"github.com/hiberus-industria/forge/cli/internal/collect"
)

// chatState es lo que VS Code sabe de la extensión de Copilot Chat.
type chatState int

const (
	// chatUnknown: no hay estado guardado o no se puede leer (versiones de
	// VS Code sin chat.setupContext, BD bloqueada…). Doctor sigue como si
	// estuviera activa.
	chatUnknown chatState = iota
	// chatActive: instalada y activa en algún perfil.
	chatActive
	// chatOff: sin instalar, desactivada u oculta en todos los perfiles con
	// estado: no escribe el fichero de telemetría y no hay uso que recoger.
	chatOff
)

// setupContextKey es la clave de VS Code (ItemTable de state.vscdb, ámbito
// perfil) donde guarda si la extensión de chat está instalada y activa
// (chatEntitlementService.ts, ChatEntitlementContext).
const setupContextKey = "chat.setupContext"

// setupContext son los campos de chat.setupContext que se leen; el resto
// (entitlement, sku, organizaciones, tracking id) se ignora. Un campo ausente
// es desconocido, no false.
type setupContext struct {
	Installed           *bool `json:"installed"`
	Disabled            *bool `json:"disabled"`
	DisabledInWorkspace *bool `json:"disabledInWorkspace"`
	Hidden              *bool `json:"hidden"`
}

// state traduce un chat.setupContext. VS Code pone disabled=true también
// cuando solo se desactivó en el último workspace abierto
// (disabledInWorkspace): eso no cuenta como apagada.
func (s setupContext) state() chatState {
	switch {
	case s.Installed == nil:
		return chatUnknown
	case !*s.Installed:
		return chatOff
	case s.Hidden != nil && *s.Hidden:
		return chatOff
	case s.Disabled != nil && *s.Disabled && (s.DisabledInWorkspace == nil || !*s.DisabledInWorkspace):
		return chatOff
	default:
		return chatActive
	}
}

// chatStateDBs son los state.vscdb de cada carpeta de usuario de VS Code
// (junto a cada workspaceStorage): el del perfil por defecto y los de los
// demás perfiles.
func chatStateDBs(roots []string) []string {
	var out []string
	for _, root := range roots {
		user := filepath.Dir(root)
		out = append(out, filepath.Join(user, "globalStorage", "state.vscdb"))
		m, _ := filepath.Glob(filepath.Join(user, "profiles", "*", "globalStorage", "state.vscdb"))
		out = append(out, m...)
	}
	return out
}

// copilotChatState junta el estado de todos los perfiles: activa si lo está
// en alguno; apagada si todos los que tienen estado dicen que no; si no,
// desconocido.
func (c *Collector) copilotChatState(ctx context.Context, env collect.Env) chatState {
	roots := storageRoots
	if c.StorageRoots != nil {
		roots = c.StorageRoots
	}
	got := chatUnknown
	for _, db := range chatStateDBs(roots(env)) {
		switch readSetupContext(ctx, db).state() {
		case chatActive:
			return chatActive
		case chatOff:
			got = chatOff
		}
	}
	return got
}

// readSetupContext lee chat.setupContext de un state.vscdb en solo lectura,
// sin bloquear a VS Code. Cualquier error da un estado vacío (desconocido).
func readSetupContext(ctx context.Context, path string) setupContext {
	var out setupContext
	if info, err := os.Stat(path); err != nil || !info.Mode().IsRegular() {
		return out
	}
	q := url.Values{}
	q.Add("mode", "ro")
	q.Add("_pragma", "query_only(1)")
	q.Add("_pragma", "busy_timeout(1000)")
	db, err := sql.Open("sqlite", "file:"+filepath.ToSlash(path)+"?"+q.Encode())
	if err != nil {
		return out
	}
	defer func() { _ = db.Close() }()
	var raw string
	if db.QueryRowContext(ctx, "SELECT value FROM ItemTable WHERE key = ?", setupContextKey).Scan(&raw) != nil {
		return out
	}
	_ = json.Unmarshal([]byte(raw), &out)
	return out
}
