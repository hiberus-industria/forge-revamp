// Package auth es la ACL de Keycloak en el CLI (04 § ACL de Keycloak): habla
// OpenID Connect con el issuer que anuncia el servidor (GET /v1/cli/config) y
// traduce sus respuestas a Tokens y errores esperados (D128).
//
// El issuer siempre sale del servidor: es el mismo con el que la API valida
// los tokens, así el claim iss de lo que se pide aquí coincide (P1.3b2).
package auth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"golang.org/x/oauth2"
)

// Scopes del device flow. offline_access da un refresh token que sobrevive al
// cierre de la sesión SSO: el daemon puede enviar semanas sin pedir login.
var Scopes = []string{"openid", "offline_access"}

// Errores esperados.
var (
	// ErrInvalidGrant: el refresh token ya no vale (caducado, revocado o la
	// sesión offline se cerró). Solo arregla un nuevo forge login.
	ErrInvalidGrant = errors.New("refresh token rejected (invalid_grant)")
	// ErrDenied: la persona rechazó el acceso en el navegador.
	ErrDenied = errors.New("access denied in the browser")
	// ErrOfflineNotAllowed: la cuenta no tiene el rol offline_access del realm.
	ErrOfflineNotAllowed = errors.New("offline tokens not allowed for this account")
	// ErrCodeExpired: el código caducó antes de confirmarlo.
	ErrCodeExpired = errors.New("device code expired")
)

// Endpoints son los del issuer (discovery de OpenID Connect).
type Endpoints struct {
	Issuer     string `json:"issuer"`
	Device     string `json:"device_authorization_endpoint"`
	Token      string `json:"token_endpoint"`
	Revocation string `json:"revocation_endpoint"`
}

// Token es lo que se guarda tras el login o un refresco.
type Token struct {
	AccessToken  string
	RefreshToken string
	Expiry       time.Time
}

// Client habla con un issuer concreto.
type Client struct {
	ClientID  string
	Endpoints Endpoints
	HTTP      *http.Client
}

// Discover lee /.well-known/openid-configuration del issuer.
func Discover(ctx context.Context, hc *http.Client, issuer, clientID string) (*Client, error) {
	u := strings.TrimRight(issuer, "/") + "/.well-known/openid-configuration"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, fmt.Errorf("build discovery request: %w", err)
	}
	res, err := hc.Do(req)
	if err != nil {
		return nil, fmt.Errorf("discover %s: %w", issuer, err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("discover %s: HTTP %d", issuer, res.StatusCode)
	}
	var ep Endpoints
	if err := json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&ep); err != nil {
		return nil, fmt.Errorf("decode discovery: %w", err)
	}
	if ep.Device == "" || ep.Token == "" {
		return nil, fmt.Errorf("discover %s: the issuer has no device authorization endpoint", issuer)
	}
	return &Client{ClientID: clientID, Endpoints: ep, HTTP: hc}, nil
}

func (c *Client) oauth() *oauth2.Config {
	return &oauth2.Config{
		ClientID: c.ClientID,
		Scopes:   Scopes,
		Endpoint: oauth2.Endpoint{
			DeviceAuthURL: c.Endpoints.Device,
			TokenURL:      c.Endpoints.Token,
			// Cliente público: client_id en el cuerpo, sin secreto.
			AuthStyle: oauth2.AuthStyleInParams,
		},
	}
}

func (c *Client) ctx(ctx context.Context) context.Context {
	return context.WithValue(ctx, oauth2.HTTPClient, c.HTTP)
}

// DeviceCode es lo que la persona tiene que confirmar en el navegador.
type DeviceCode struct {
	UserCode        string
	VerificationURI string
	// VerificationURIComplete lleva el código incluido (puede faltar).
	VerificationURIComplete string
	Expiry                  time.Time
	raw                     *oauth2.DeviceAuthResponse
}

// BrowserURL es la URL que se abre: con el código incluido si la hay.
func (d DeviceCode) BrowserURL() string {
	if d.VerificationURIComplete != "" {
		return d.VerificationURIComplete
	}
	return d.VerificationURI
}

// StartDevice pide un código de dispositivo (RFC 8628 § 3.1).
func (c *Client) StartDevice(ctx context.Context) (DeviceCode, error) {
	r, err := c.oauth().DeviceAuth(c.ctx(ctx))
	if err != nil {
		return DeviceCode{}, fmt.Errorf("start device flow: %w", err)
	}
	return DeviceCode{
		UserCode: r.UserCode, VerificationURI: r.VerificationURI,
		VerificationURIComplete: r.VerificationURIComplete, Expiry: r.Expiry, raw: r,
	}, nil
}

// WaitDevice espera a que la persona confirme (RFC 8628 § 3.4–3.5).
func (c *Client) WaitDevice(ctx context.Context, code DeviceCode) (Token, error) {
	t, err := c.oauth().DeviceAccessToken(c.ctx(ctx), code.raw)
	if err != nil {
		return Token{}, translate("wait for device confirmation", err)
	}
	return fromOAuth(t)
}

// Refresh renueva el access token. Un refresh token que ya no vale da
// ErrInvalidGrant; un fallo de red u otro error del servidor, no.
func (c *Client) Refresh(ctx context.Context, refreshToken string) (Token, error) {
	// Expiry en el pasado: obliga al TokenSource de oauth2 a refrescar.
	src := c.oauth().TokenSource(c.ctx(ctx), &oauth2.Token{RefreshToken: refreshToken, Expiry: time.Unix(1, 0)})
	t, err := src.Token()
	if err != nil {
		return Token{}, translate("refresh token", err)
	}
	tok, err := fromOAuth(t)
	if err != nil {
		return Token{}, err
	}
	if tok.RefreshToken == "" { // el servidor puede no rotarlo
		tok.RefreshToken = refreshToken
	}
	return tok, nil
}

// Revoke revoca el refresh token (RFC 7009), si el issuer lo permite. Sirve
// para cerrar la sesión offline en Keycloak al hacer forge logout.
func (c *Client) Revoke(ctx context.Context, refreshToken string) error {
	if c.Endpoints.Revocation == "" {
		return nil
	}
	form := url.Values{"client_id": {c.ClientID}, "token": {refreshToken}, "token_type_hint": {"refresh_token"}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.Endpoints.Revocation, strings.NewReader(form.Encode()))
	if err != nil {
		return fmt.Errorf("build revocation request: %w", err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	res, err := c.HTTP.Do(req)
	if err != nil {
		return fmt.Errorf("revoke token: %w", err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("revoke token: HTTP %d", res.StatusCode)
	}
	return nil
}

func fromOAuth(t *oauth2.Token) (Token, error) {
	if t.AccessToken == "" {
		return Token{}, errors.New("token response without access_token")
	}
	return Token{AccessToken: t.AccessToken, RefreshToken: t.RefreshToken, Expiry: t.Expiry}, nil
}

func translate(op string, err error) error {
	var re *oauth2.RetrieveError
	if errors.As(err, &re) {
		switch re.ErrorCode {
		case "invalid_grant":
			return fmt.Errorf("%s: %w: %s", op, ErrInvalidGrant, re.ErrorDescription)
		case "access_denied":
			return fmt.Errorf("%s: %w", op, ErrDenied)
		case "not_allowed":
			return fmt.Errorf("%s: %w: %s", op, ErrOfflineNotAllowed, re.ErrorDescription)
		case "expired_token":
			return fmt.Errorf("%s: %w", op, ErrCodeExpired)
		}
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return fmt.Errorf("%s: %w", op, ErrCodeExpired)
	}
	return fmt.Errorf("%s: %w", op, err)
}
