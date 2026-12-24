package setup

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/api"
)

// KeyAPI es lo que el paso de la clave de Redmine necesita de la API.
type KeyAPI interface {
	RedmineKey(ctx context.Context) (api.RedmineKey, error)
	SaveRedmineKey(ctx context.Context, apiKey string) (api.RedmineKey, error)
}

// AskKey pide la clave a la persona. problem es por qué se vuelve a pedir
// (vacío la primera vez). Una respuesta vacía es «más tarde».
type AskKey func(ctx context.Context, problem string) (string, error)

// KeyState es cómo acaba el paso.
type KeyState int

const (
	// KeySaved es que hay una clave válida (guardada ahora o de antes).
	KeySaved KeyState = iota
	// KeyPending es que no hay clave; la persona puede darla más tarde.
	KeyPending
)

// KeyOutcome es el resultado del paso, con el texto que lo explica.
type KeyOutcome struct {
	State  KeyState
	Detail string
}

// Textos del paso (08 § Comandos, P2.3a2).
const (
	keyWhere       = "Está en Redmine › Mi cuenta › Clave de acceso a la API."
	keyLater       = "Pendiente: ejecuta forge setup cuando la tengas. " + keyWhere
	keyNoRedmine   = "Este servidor de Forge no tiene Redmine configurado: no hace falta clave por ahora."
	keyForgeDown   = "Forge no responde: vuelve a probar con forge setup en unos minutos."
	keyRedmineDown = "Redmine no responde: vuelve a probar con forge setup en unos minutos."
	keyBadFormat   = "Eso no parece una clave: son 40 caracteres sin espacios."
)

// RedmineKey es el paso «clave Redmine» de forge setup (posponible): si ya
// hay una clave válida no pregunta; si no, la pide con ask (nil = sin
// terminal: queda pendiente), la envía con PUT /v1/me/credentials/redmine y,
// si el servidor la rechaza, explica por qué y la vuelve a pedir.
func RedmineKey(ctx context.Context, keys KeyAPI, ask AskKey) (KeyOutcome, error) {
	current, err := keys.RedmineKey(ctx)
	problem := ""
	switch status := statusOf(err); {
	case err == nil && !current.Invalid:
		return saved("Ya estaba guardada", current), nil
	case err == nil:
		problem = "Redmine ya no acepta tu clave guardada (…" + current.Last4 + "): pega la nueva."
	case status == http.StatusNotFound:
	case status == http.StatusServiceUnavailable:
		return KeyOutcome{State: KeyPending, Detail: unavailable(err)}, nil
	default:
		return KeyOutcome{}, err
	}
	if ask == nil {
		return KeyOutcome{State: KeyPending, Detail: keyLater}, nil
	}
	for {
		key, err := ask(ctx, problem)
		if err != nil {
			return KeyOutcome{}, err
		}
		key = strings.TrimSpace(key)
		if key == "" {
			return KeyOutcome{State: KeyPending, Detail: keyLater}, nil
		}
		got, err := keys.SaveRedmineKey(ctx, key)
		if err == nil {
			return saved("Guardada", got), nil
		}
		var he *api.HTTPError
		if !errors.As(err, &he) {
			return KeyOutcome{}, err
		}
		switch he.Status {
		case http.StatusBadRequest:
			problem = keyBadFormat
		case http.StatusUnprocessableEntity, http.StatusConflict:
			// 422: no vale, es de otra persona o la cuenta oculta su email
			// (el detail dice cómo mostrarlo); 409: la cuenta ya es de otra
			// persona de Forge.
			problem = explain(he.Problem)
		case http.StatusBadGateway:
			return KeyOutcome{State: KeyPending, Detail: keyRedmineDown}, nil
		case http.StatusServiceUnavailable:
			return KeyOutcome{State: KeyPending, Detail: unavailable(err)}, nil
		default:
			return KeyOutcome{}, err
		}
	}
}

// unavailable explica un 503: sin Redmine solo si lo dice el type (D216); con
// cualquier otro, Forge no puede atender ahora.
func unavailable(err error) string {
	if errors.Is(err, api.ErrTrackerNotConfigured) {
		return keyNoRedmine
	}
	return keyForgeDown
}

func saved(prefix string, k api.RedmineKey) KeyOutcome {
	return KeyOutcome{State: KeySaved, Detail: prefix + ": " + k.Login + " (…" + k.Last4 + ")."}
}

// explain junta el título y el detalle del problema del servidor.
func explain(p api.Problem) string {
	title := strings.TrimSuffix(strings.TrimSpace(p.Title), ".")
	switch {
	case title == "":
		return strings.TrimSpace(p.Detail)
	case p.Detail == "":
		return title + "."
	default:
		return title + ". " + strings.TrimSpace(p.Detail)
	}
}

func statusOf(err error) int {
	var he *api.HTTPError
	if errors.As(err, &he) {
		return he.Status
	}
	return 0
}
