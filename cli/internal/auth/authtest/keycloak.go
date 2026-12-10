// Package authtest es un Keycloak de prueba: discovery, device authorization
// grant (RFC 8628), refresh token y revocación, con el formato de respuesta
// de Keycloak. Solo para tests.
package authtest

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"time"
)

// Keycloak es el servidor de prueba. Los campos se pueden cambiar entre
// peticiones desde el test.
type Keycloak struct {
	*httptest.Server
	ClientID string
	// PendingPolls: cuántas veces responde authorization_pending antes del token.
	PendingPolls int
	// DenyDevice: la persona rechaza el acceso.
	DenyDevice bool
	// InvalidGrant: el refresh token ya no vale.
	InvalidGrant atomic.Bool
	// RefreshDelay simula un Keycloak lento (para probar el lock).
	RefreshDelay time.Duration
	// TokenTTL es la vida del access token (expires_in).
	TokenTTL time.Duration

	Refreshes atomic.Int32
	Revoked   atomic.Int32

	mu     sync.Mutex
	polls  int
	serial int
}

// UserCode es el código que muestra el device flow.
const UserCode = "WDJB-MJHT"

// New arranca el servidor; se cierra con t.Cleanup en el test.
func New(clientID string) *Keycloak {
	k := &Keycloak{ClientID: clientID, TokenTTL: 5 * time.Minute}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /realms/forge/.well-known/openid-configuration", func(w http.ResponseWriter, _ *http.Request) {
		base := k.URL + "/realms/forge/protocol/openid-connect"
		writeJSON(w, 200, map[string]string{
			"issuer":                        k.Issuer(),
			"device_authorization_endpoint": base + "/auth/device",
			"token_endpoint":                base + "/token",
			"revocation_endpoint":           base + "/revoke",
		})
	})
	mux.HandleFunc("POST /realms/forge/protocol/openid-connect/auth/device", func(w http.ResponseWriter, r *http.Request) {
		if r.FormValue("client_id") != k.ClientID {
			writeJSON(w, 401, map[string]string{"error": "invalid_client"})
			return
		}
		writeJSON(w, 200, map[string]any{
			"device_code": "dc-1", "user_code": UserCode,
			"verification_uri":          k.URL + "/realms/forge/device",
			"verification_uri_complete": k.URL + "/realms/forge/device?user_code=" + UserCode,
			"expires_in":                600, "interval": 1,
		})
	})
	mux.HandleFunc("POST /realms/forge/protocol/openid-connect/token", k.token)
	mux.HandleFunc("POST /realms/forge/protocol/openid-connect/revoke", func(w http.ResponseWriter, _ *http.Request) {
		k.Revoked.Add(1)
		w.WriteHeader(200)
	})
	k.Server = httptest.NewServer(mux)
	return k
}

// Issuer es la URL del realm.
func (k *Keycloak) Issuer() string { return k.URL + "/realms/forge" }

func (k *Keycloak) token(w http.ResponseWriter, r *http.Request) {
	if r.FormValue("client_id") != k.ClientID {
		writeJSON(w, 401, map[string]string{"error": "invalid_client"})
		return
	}
	switch r.FormValue("grant_type") {
	case "urn:ietf:params:oauth:grant-type:device_code":
		k.mu.Lock()
		k.polls++
		pending := k.polls <= k.PendingPolls
		k.mu.Unlock()
		switch {
		case k.DenyDevice:
			writeJSON(w, 400, map[string]string{"error": "access_denied"})
		case pending:
			writeJSON(w, 400, map[string]string{"error": "authorization_pending"})
		default:
			k.issue(w)
		}
	case "refresh_token":
		k.Refreshes.Add(1)
		time.Sleep(k.RefreshDelay)
		if k.InvalidGrant.Load() {
			writeJSON(w, 400, map[string]string{"error": "invalid_grant", "error_description": "Offline session not active"})
			return
		}
		k.issue(w)
	default:
		writeJSON(w, 400, map[string]string{"error": "unsupported_grant_type"})
	}
}

func (k *Keycloak) issue(w http.ResponseWriter) {
	k.mu.Lock()
	k.serial++
	n := k.serial
	k.mu.Unlock()
	writeJSON(w, 200, map[string]any{
		"access_token": fmt.Sprintf("access-%d", n), "refresh_token": fmt.Sprintf("refresh-%d", n),
		"token_type": "Bearer", "expires_in": int(k.TokenTTL.Seconds()), "refresh_expires_in": 0,
		"scope": "openid offline_access",
	})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
