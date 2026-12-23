package setup

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/api"
)

// fakeKeys responde GET con current/getErr y cada PUT con la siguiente
// respuesta de puts.
type fakeKeys struct {
	current api.RedmineKey
	getErr  error
	puts    []error
	saved   []string
}

func (f *fakeKeys) RedmineKey(context.Context) (api.RedmineKey, error) {
	return f.current, f.getErr
}

func (f *fakeKeys) SaveRedmineKey(_ context.Context, key string) (api.RedmineKey, error) {
	f.saved = append(f.saved, key)
	err := f.puts[0]
	f.puts = f.puts[1:]
	if err != nil {
		return api.RedmineKey{}, err
	}
	return api.RedmineKey{Login: "ana.garcia", Last4: key[len(key)-4:]}, nil
}

func httpErr(status int, title, detail string) error {
	return &api.HTTPError{Status: status, Problem: api.Problem{Title: title, Detail: detail}}
}

// answers devuelve las respuestas en orden y guarda los problemas con que se
// pidió cada una.
func answers(problems *[]string, keys ...string) AskKey {
	return func(_ context.Context, problem string) (string, error) {
		*problems = append(*problems, problem)
		k := keys[0]
		keys = keys[1:]
		return k, nil
	}
}

func TestRedmineKeyAlreadySavedDoesNotAsk(t *testing.T) {
	f := &fakeKeys{current: api.RedmineKey{Login: "ana.garcia", Last4: "4567"}}
	got, err := RedmineKey(context.Background(), f, func(context.Context, string) (string, error) {
		t.Fatal("no debería preguntar")
		return "", nil
	})
	if err != nil || got.State != KeySaved || got.Detail != "Ya estaba guardada: ana.garcia (…4567)." {
		t.Fatalf("got %+v, %v", got, err)
	}
}

func TestRedmineKeySavesAfterExplainingA422(t *testing.T) {
	f := &fakeKeys{
		getErr: httpErr(http.StatusNotFound, "Sin clave de Redmine", ""),
		puts: []error{
			httpErr(http.StatusUnprocessableEntity, "La clave es de otra persona", "Copia la clave desde tu cuenta."),
			nil,
		},
	}
	var problems []string
	got, err := RedmineKey(context.Background(), f, answers(&problems, "clave-de-marta", " clave-de-ana-1234 "))
	if err != nil || got.State != KeySaved || got.Detail != "Guardada: ana.garcia (…1234)." {
		t.Fatalf("got %+v, %v", got, err)
	}
	want := []string{"", "La clave es de otra persona. Copia la clave desde tu cuenta."}
	if strings.Join(problems, "|") != strings.Join(want, "|") {
		t.Fatalf("problems = %q", problems)
	}
	if f.saved[1] != "clave-de-ana-1234" {
		t.Fatalf("saved = %q", f.saved)
	}
}

func TestRedmineKeyExplainsConflictAndFormat(t *testing.T) {
	f := &fakeKeys{
		getErr: httpErr(http.StatusNotFound, "", ""),
		puts: []error{
			httpErr(http.StatusConflict, "Cuenta de Redmine ya usada", "Esa cuenta de Redmine ya es de otra persona de Forge."),
			httpErr(http.StatusBadRequest, "Cuerpo no válido", ""),
		},
	}
	var problems []string
	got, err := RedmineKey(context.Background(), f, answers(&problems, "clave-ajena", "con espacios", ""))
	if err != nil || got.State != KeyPending || !strings.HasPrefix(got.Detail, "Pendiente") {
		t.Fatalf("got %+v, %v", got, err)
	}
	if problems[1] != "Cuenta de Redmine ya usada. Esa cuenta de Redmine ya es de otra persona de Forge." || problems[2] != keyBadFormat {
		t.Fatalf("problems = %q", problems)
	}
}

func TestRedmineKeyServerWithoutRedmine(t *testing.T) {
	noTracker := &api.HTTPError{Status: http.StatusServiceUnavailable, Problem: api.Problem{Type: api.TypeTrackerNotConfigured}}
	for name, f := range map[string]*fakeKeys{
		"al leer":    {getErr: noTracker},
		"al guardar": {getErr: httpErr(http.StatusNotFound, "", ""), puts: []error{noTracker}},
	} {
		var problems []string
		got, err := RedmineKey(context.Background(), f, answers(&problems, "clave-de-ana-1234"))
		if err != nil || got.State != KeyPending || got.Detail != keyNoRedmine {
			t.Fatalf("%s: got %+v, %v", name, got, err)
		}
	}
}

// Un 503 que no es «sin Redmine» (Keycloak caído, un despliegue): la clave
// queda pendiente porque Forge no responde.
func TestRedmineKeyForgeDown(t *testing.T) {
	down := &api.HTTPError{Status: http.StatusServiceUnavailable, Problem: api.Problem{Type: "urn:forge:identity-unavailable"}}
	for name, f := range map[string]*fakeKeys{
		"al leer":             {getErr: down},
		"al guardar":          {getErr: httpErr(http.StatusNotFound, "", ""), puts: []error{down}},
		"sin type (el proxy)": {getErr: httpErr(http.StatusServiceUnavailable, "", "")},
	} {
		var problems []string
		got, err := RedmineKey(context.Background(), f, answers(&problems, "clave-de-ana-1234"))
		if err != nil || got.State != KeyPending || got.Detail != keyForgeDown {
			t.Fatalf("%s: got %+v, %v", name, got, err)
		}
	}
}

func TestRedmineKeyRedmineDown(t *testing.T) {
	f := &fakeKeys{getErr: httpErr(http.StatusNotFound, "", ""), puts: []error{httpErr(http.StatusBadGateway, "Redmine no responde", "")}}
	var problems []string
	got, err := RedmineKey(context.Background(), f, answers(&problems, "clave-de-ana-1234"))
	if err != nil || got.State != KeyPending || got.Detail != keyRedmineDown {
		t.Fatalf("got %+v, %v", got, err)
	}
}

func TestRedmineKeyInvalidAsksAgainAndWithoutTerminalStaysPending(t *testing.T) {
	f := &fakeKeys{current: api.RedmineKey{Login: "ana.garcia", Last4: "4567", Invalid: true}, puts: []error{nil}}
	var problems []string
	if _, err := RedmineKey(context.Background(), f, answers(&problems, "clave-nueva-9999")); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(problems[0], "…4567") {
		t.Fatalf("problems = %q", problems)
	}

	got, err := RedmineKey(context.Background(), &fakeKeys{getErr: httpErr(http.StatusNotFound, "", "")}, nil)
	if err != nil || got.State != KeyPending {
		t.Fatalf("sin terminal: %+v, %v", got, err)
	}
}

func TestRedmineKeyUnexpectedErrorsBubbleUp(t *testing.T) {
	boom := errors.New("connection refused")
	if _, err := RedmineKey(context.Background(), &fakeKeys{getErr: boom}, nil); !errors.Is(err, boom) {
		t.Fatalf("err = %v", err)
	}
}
