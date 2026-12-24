// Package api es el cliente de la API de Forge que usa el CLI: ingesta,
// canales, registro de dispositivo, heartbeat y clave de Redmine
// (contracts/openapi.yaml).
package api

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"
)

// TokenSource da el access token vigente. Lo implementa internal/credentials;
// solo el daemon lo refresca. Si la sesión ya no se puede renovar, devuelve un
// error que cumple errors.Is(err, ErrSessionExpired).
type TokenSource interface {
	Token(ctx context.Context) (string, error)
}

// Renewer es una fuente que puede renovar un token que el servidor rechaza con
// un 401 aunque no haya caducado. rejected es el rechazado: si la fuente ya
// tiene otro, devuelve ese; si no tiene ninguno mejor, devuelve el mismo.
type Renewer interface {
	Renew(ctx context.Context, rejected string) (string, error)
}

// StaticToken es una fuente fija (tests y desarrollo).
type StaticToken string

// Token devuelve el token fijo.
func (s StaticToken) Token(context.Context) (string, error) { return string(s), nil }

// Errores esperados de la API (D128). HTTPError los satisface con errors.Is.
var (
	// ErrSessionExpired: no hay sesión o no se puede renovar (invalid_grant): forge login.
	ErrSessionExpired = errors.New("session expired")
	ErrUnauthorized   = errors.New("unauthorized")
	ErrRateLimited    = errors.New("rate limited")
	// Los que se distinguen por el type del Problem, nunca por el estado ni
	// el texto (D216): un proxy también responde 403 y 503.

	// ErrNoAccess: la cuenta no tiene ningún rol de Forge o está desactivada.
	ErrNoAccess = errors.New("the account has no access to Forge")
	// ErrDeviceNotAllowed: dispositivo revocado, de otra persona o que no consta.
	ErrDeviceNotAllowed = errors.New("device not allowed")
	// ErrTrackerNotConfigured: este servidor de Forge no tiene Redmine.
	ErrTrackerNotConfigured = errors.New("tracker not configured")
)

// type de los errores que el CLI distingue (09 § API REST).
const (
	TypeNoAccess             = "urn:forge:no-access"
	TypeDeviceNotAllowed     = "urn:forge:device-not-allowed"
	TypeTrackerNotConfigured = "urn:forge:tracker-not-configured"
)

// Problem es el detalle de error RFC 9457.
type Problem struct {
	Type   string `json:"type,omitempty"`
	Title  string `json:"title,omitempty"`
	Status int    `json:"status,omitempty"`
	Detail string `json:"detail,omitempty"`
}

// HTTPError es una respuesta no 2xx.
type HTTPError struct {
	Status     int
	Problem    Problem
	RetryAfter time.Duration // solo 429
}

func (e *HTTPError) Error() string {
	msg := fmt.Sprintf("api: HTTP %d", e.Status)
	if e.Problem.Title != "" {
		msg += ": " + e.Problem.Title
	}
	if e.Problem.Detail != "" {
		msg += ": " + e.Problem.Detail
	}
	return msg
}

// Is permite errors.Is(err, ErrUnauthorized) y similares.
func (e *HTTPError) Is(target error) bool {
	switch target {
	case ErrUnauthorized:
		return e.Status == http.StatusUnauthorized
	case ErrRateLimited:
		return e.Status == http.StatusTooManyRequests
	case ErrNoAccess:
		return e.Status == http.StatusForbidden && e.Problem.Type == TypeNoAccess
	case ErrDeviceNotAllowed:
		return e.Status == http.StatusForbidden && e.Problem.Type == TypeDeviceNotAllowed
	case ErrTrackerNotConfigured:
		return e.Status == http.StatusServiceUnavailable && e.Problem.Type == TypeTrackerNotConfigured
	}
	return false
}

// Client habla con la API.
type Client struct {
	base  string
	http  *http.Client
	token TokenSource
}

// New crea un cliente. base es la URL del servidor sin /v1. Con token nil
// solo sirven los endpoints públicos (CLIConfig).
func New(base string, token TokenSource) *Client {
	return &Client{
		base:  strings.TrimRight(base, "/"),
		http:  &http.Client{Timeout: 30 * time.Second, Transport: otelhttp.NewTransport(http.DefaultTransport)},
		token: token,
	}
}

// --- Arranque y persona ---

// CLIConfig es la respuesta de GET /v1/cli/config: dónde autenticarse.
type CLIConfig struct {
	Issuer   string `json:"issuer"`
	ClientID string `json:"clientId"`
}

// CLIConfig lee la configuración de autenticación (público, sin token).
func (c *Client) CLIConfig(ctx context.Context) (CLIConfig, error) {
	var out CLIConfig
	if err := c.do(ctx, http.MethodGet, "/v1/cli/config", nil, nil, &out); err != nil {
		return CLIConfig{}, err
	}
	if out.Issuer == "" || out.ClientID == "" {
		return CLIConfig{}, errors.New("GET /v1/cli/config: incomplete response")
	}
	return out, nil
}

// Me es la persona del token.
type Me struct {
	ID    string   `json:"id"`
	Email string   `json:"email"`
	Name  string   `json:"name"`
	Roles []string `json:"roles"`
}

// Me lee la persona del token (GET /v1/me).
func (c *Client) Me(ctx context.Context) (Me, error) {
	var out Me
	err := c.do(ctx, http.MethodGet, "/v1/me", nil, nil, &out)
	return out, err
}

// --- Clave de Redmine (D120) ---

// RedmineKey es la clave de Redmine guardada de la persona, sin el secreto.
type RedmineKey struct {
	Login string `json:"login"`
	Last4 string `json:"last4"`
	// Invalid: Redmine la rechazó (401) y no se usa hasta guardar otra.
	Invalid bool `json:"invalid"`
}

// RedmineKey lee la clave guardada (GET /v1/me/credentials/redmine): 404 si
// no hay, 503 si el servidor no tiene Redmine (*HTTPError).
func (c *Client) RedmineKey(ctx context.Context) (RedmineKey, error) {
	var out RedmineKey
	err := c.do(ctx, http.MethodGet, "/v1/me/credentials/redmine", nil, nil, &out)
	return out, err
}

// SaveRedmineKey guarda la clave (PUT /v1/me/credentials/redmine). El
// servidor la comprueba con Redmine: 422 si no vale o no es de la persona,
// 409 si la cuenta ya es de otra persona, 502 si Redmine no responde y 503 si
// el servidor no tiene Redmine (*HTTPError con el Problem).
func (c *Client) SaveRedmineKey(ctx context.Context, apiKey string) (RedmineKey, error) {
	body, err := json.Marshal(struct {
		APIKey string `json:"apiKey"`
	}{apiKey})
	if err != nil {
		return RedmineKey{}, fmt.Errorf("encode redmine key: %w", err)
	}
	var out RedmineKey
	err = c.do(ctx, http.MethodPut, "/v1/me/credentials/redmine", body, nil, &out)
	return out, err
}

// --- Ingesta ---

// RejectedEvent es un evento del lote que el servidor no acepta (D114).
type RejectedEvent struct {
	Index   int     `json:"index"`
	EventID *string `json:"eventId"`
	Reason  string  `json:"reason"`
	Detail  string  `json:"detail,omitempty"`
}

// IngestResult es el resultado por lote.
type IngestResult struct {
	Accepted   int             `json:"accepted"`
	Duplicated int             `json:"duplicated"`
	Superseded int             `json:"superseded"`
	Rejected   []RejectedEvent `json:"rejected"`
}

// Ingest envía un lote (≤ 500) de eventos ya serializados, comprimido con gzip.
func (c *Client) Ingest(ctx context.Context, events []json.RawMessage) (IngestResult, error) {
	var body bytes.Buffer
	zw := gzip.NewWriter(&body)
	if err := json.NewEncoder(zw).Encode(struct {
		Events []json.RawMessage `json:"events"`
	}{events}); err != nil {
		return IngestResult{}, fmt.Errorf("encode batch: %w", err)
	}
	if err := zw.Close(); err != nil {
		return IngestResult{}, fmt.Errorf("compress batch: %w", err)
	}
	var out IngestResult
	err := c.do(ctx, http.MethodPost, "/v1/ingest/events", body.Bytes(), map[string]string{"Content-Encoding": "gzip"}, &out)
	return out, err
}

// Channel es un canal que paga Hiberus (D58). Provider "*" es el comodín.
type Channel struct {
	ToolKind string `json:"toolKind"`
	Provider string `json:"provider"`
}

// Channels lee la lista de canales.
func (c *Client) Channels(ctx context.Context) ([]Channel, error) {
	var out struct {
		Items []Channel `json:"items"`
	}
	if err := c.do(ctx, http.MethodGet, "/v1/ingest/channels", nil, nil, &out); err != nil {
		return nil, err
	}
	return out.Items, nil
}

// --- Dispositivos ---

// DeviceRegistration es el cuerpo de POST /v1/devices (D123).
type DeviceRegistration struct {
	DeviceID    *string `json:"deviceId"`
	Label       string  `json:"label"`
	OS          string  `json:"os"`
	Arch        string  `json:"arch"`
	MachineHash string  `json:"machineHash"`
}

// Device es un dispositivo registrado.
type Device struct {
	ID        string    `json:"id"`
	Label     string    `json:"label"`
	OS        string    `json:"os"`
	Arch      string    `json:"arch"`
	CreatedAt time.Time `json:"createdAt"`
}

// RegisterDevice registra el dispositivo de forma idempotente.
func (c *Client) RegisterDevice(ctx context.Context, reg DeviceRegistration) (Device, error) {
	body, err := json.Marshal(reg)
	if err != nil {
		return Device{}, fmt.Errorf("encode registration: %w", err)
	}
	var out Device
	err = c.do(ctx, http.MethodPost, "/v1/devices", body, nil, &out)
	return out, err
}

// TestedRange es el rango de versiones del harness con fixtures (D104).
type TestedRange struct {
	Min *string `json:"min"`
	Max *string `json:"max"`
}

// CollectorStatus es el estado de un recolector en el heartbeat.
type CollectorStatus struct {
	ToolKind       string         `json:"toolKind"`
	Detected       bool           `json:"detected"`
	HarnessVersion *string        `json:"harnessVersion"`
	TestedRange    *TestedRange   `json:"testedRange"`
	State          string         `json:"state"`
	Reason         *string        `json:"reason"`
	Since          *time.Time     `json:"since"`
	Malformed      map[string]int `json:"malformed"`
	LastEventAt    *time.Time     `json:"lastEventAt"`
}

// DiscardedChannel es el recuento de consumos descartados de un canal (D58).
type DiscardedChannel struct {
	ToolKind    string `json:"toolKind"`
	ProviderRaw string `json:"providerRaw"`
	Count       int64  `json:"count"`
}

// RejectedUsage es el recuento de usos que rechazó el servidor, por herramienta
// y motivo (D218).
type RejectedUsage struct {
	ToolKind string `json:"toolKind"`
	Reason   string `json:"reason"`
	Count    int64  `json:"count"`
}

// Heartbeat es el cuerpo de POST /v1/devices/heartbeat.
type Heartbeat struct {
	DeviceID          string             `json:"deviceId"`
	CLIVersion        string             `json:"cliVersion"`
	Collectors        []CollectorStatus  `json:"collectors"`
	DiscardedChannels []DiscardedChannel `json:"discardedChannels"`
	Rejected          []RejectedUsage    `json:"rejected"`
	Doctor            map[string]any     `json:"doctor"`
	ResyncDone        []string           `json:"resyncDone,omitempty"`
	Backfill          *Backfill          `json:"backfill"`
}

// Backfill es la recuperación del mes (D168): desde qué día lee la primera
// pasada y cuándo terminó (nil mientras sigue).
type Backfill struct {
	Since  string  `json:"since"`
	DoneAt *string `json:"doneAt"`
}

// ResyncRequest es una relectura pendiente (D104).
type ResyncRequest struct {
	ID            string  `json:"id"`
	ToolKind      string  `json:"toolKind"`
	ToolVersion   *string `json:"toolVersion"`
	Since         string  `json:"since"`
	MinCLIVersion string  `json:"minCliVersion"`
}

// HeartbeatReply son las instrucciones del servidor.
type HeartbeatReply struct {
	MinCLIVersion  string          `json:"minCliVersion"`
	ResyncRequests []ResyncRequest `json:"resyncRequests"`
}

// SendHeartbeat envía el estado del dispositivo.
func (c *Client) SendHeartbeat(ctx context.Context, hb Heartbeat) (HeartbeatReply, error) {
	if hb.Collectors == nil {
		hb.Collectors = []CollectorStatus{}
	}
	if hb.DiscardedChannels == nil {
		hb.DiscardedChannels = []DiscardedChannel{}
	}
	if hb.Rejected == nil {
		hb.Rejected = []RejectedUsage{}
	}
	body, err := json.Marshal(hb)
	if err != nil {
		return HeartbeatReply{}, fmt.Errorf("encode heartbeat: %w", err)
	}
	var out HeartbeatReply
	err = c.do(ctx, http.MethodPost, "/v1/devices/heartbeat", body, nil, &out)
	return out, err
}

// --- Transporte ---

// do hace la petición. Si el servidor rechaza el token con un 401 y la fuente
// sabe renovarlo (solo la del daemon), lo renueva y repite una vez (D216).
func (c *Client) do(ctx context.Context, method, path string, body []byte, headers map[string]string, out any) error {
	if c.token == nil {
		return c.send(ctx, method, path, "", body, headers, out)
	}
	tok, err := c.token.Token(ctx)
	if err != nil {
		return fmt.Errorf("get access token: %w", err)
	}
	err = c.send(ctx, method, path, tok, body, headers, out)
	r, ok := c.token.(Renewer)
	if !ok || !errors.Is(err, ErrUnauthorized) {
		return err
	}
	renewed, renewErr := r.Renew(ctx, tok)
	if renewErr != nil {
		// Manda el motivo de no poder renovar: invalid_grant para el envío;
		// Keycloak sin responder, no.
		return fmt.Errorf("renew rejected access token: %w", renewErr)
	}
	if renewed == tok {
		return err
	}
	return c.send(ctx, method, path, renewed, body, headers, out)
}

// send hace una petición con ese token (vacío: sin autenticar).
func (c *Client) send(ctx context.Context, method, path, token string, body []byte, headers map[string]string, out any) error {
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, rd)
	if err != nil {
		return fmt.Errorf("build %s %s: %w", method, path, err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	res, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("%s %s: %w", method, path, err)
	}
	defer func() { _ = res.Body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return fmt.Errorf("read %s %s: %w", method, path, err)
	}
	if res.StatusCode < 200 || res.StatusCode > 299 {
		e := &HTTPError{Status: res.StatusCode}
		_ = json.Unmarshal(raw, &e.Problem) // el cuerpo puede no ser un Problem
		if res.StatusCode == http.StatusTooManyRequests {
			e.RetryAfter = parseRetryAfter(res.Header.Get("Retry-After"))
		}
		return fmt.Errorf("%s %s: %w", method, path, e)
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return fmt.Errorf("decode %s %s: %w", method, path, err)
	}
	return nil
}

func parseRetryAfter(v string) time.Duration {
	if s, err := strconv.Atoi(strings.TrimSpace(v)); err == nil && s > 0 {
		return time.Duration(s) * time.Second
	}
	return time.Minute
}
