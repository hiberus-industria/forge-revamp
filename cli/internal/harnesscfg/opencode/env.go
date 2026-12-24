package opencode

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/jsonc"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// Tool es opencode.
type Tool struct{ Run Run }

// Kind es su tool.kind.
func (Tool) Kind() string { return "opencode" }

func configDir(e harnesscfg.Env) string { return filepath.Join(e.ConfigDir(), "opencode") }

// serviceFile es la configuración de su servicio. La escribe opencode.
func serviceFile(e harnesscfg.Env) string { return filepath.Join(configDir(e), "service.json") }

// Detect lo da por instalado si está su carpeta.
func (Tool) Detect(e harnesscfg.Env) harnesscfg.Detection {
	if !harnesscfg.IsDir(configDir(e)) {
		return harnesscfg.Detection{}
	}
	return harnesscfg.Detection{Installed: true, Paths: []string{serviceFile(e), PluginDir(e)}}
}

// Inspect dice cómo está su telemetría.
func (t Tool) Inspect(ctx context.Context, e harnesscfg.Env) (harnesscfg.Inspection, error) {
	i, _, err := t.inspect(ctx, e)
	return i, err
}

func (t Tool) inspect(ctx context.Context, e harnesscfg.Env) (i harnesscfg.Inspection, current string, err error) {
	if err := e.Valid(); err != nil {
		return i, "", err
	}
	i.Where = serviceFile(e)
	if t.Run == nil {
		return i, "", nil
	}
	if current, err = t.endpoint(ctx); err != nil {
		return i, "", err
	}
	// El servicio hereda el entorno de quien lo arranca y ya exporta ahí; la variable de Forge,
	// que va en su configuración, le ganaría.
	where, err := e.ForeignEndpoint(ctx)
	switch {
	case err != nil:
		return i, "", err
	case where != "":
		i.State, i.Where = harnesscfg.OtherDestination, where
	case current == e.URL(""):
		i = harnesscfg.Inspection{State: harnesscfg.Applied}
	case current != "" && !e.OwnURL(current, ""):
		i.State, i.Where = harnesscfg.OtherDestination, harnesscfg.EndpointVar+" ("+serviceFile(e)+")"
	}
	return i, current, nil
}

// Apply deja el plugin y la telemetría. Cambiar la variable para su servicio y corta la
// respuesta en curso: se hace solo si hace falta y no está respondiendo.
func (t Tool) Apply(ctx context.Context, e harnesscfg.Env) (harnesscfg.Change, error) {
	if err := e.Valid(); err != nil {
		return harnesscfg.Change{}, err
	}
	c, perr := applyPlugin(e)
	i, current, err := t.inspect(ctx, e)
	if err != nil || t.Run == nil {
		return c, errors.Join(perr, err)
	}
	set := i.State == harnesscfg.Missing
	if !set && (i.State == harnesscfg.Applied || !e.OwnURL(current, "")) {
		return c, perr
	}
	busy, err := t.busy(ctx)
	if err != nil || busy {
		c.Deferred = busy
		return c, errors.Join(perr, err)
	}
	if set {
		err = t.setEndpoint(ctx, e, current)
	} else {
		err = t.unsetEndpoint(ctx, e)
	}
	if err == nil {
		c.Add(harnesscfg.Change{Files: []string{serviceFile(e)}, Telemetry: true})
	}
	return c, errors.Join(perr, err)
}

// Remove quita el plugin y la telemetría, aunque esté respondiendo: quien desinstala lo ha
// confirmado antes (Interrupts). Sin su binario, la variable la tiene que quitar la persona.
func (t Tool) Remove(ctx context.Context, e harnesscfg.Env) (harnesscfg.Change, error) {
	if err := e.Valid(); err != nil {
		return harnesscfg.Change{}, err
	}
	c, perr := removePlugin(e)
	if t.Run == nil {
		return c, errors.Join(perr, leftBehind(e))
	}
	if own, err := t.own(ctx, e); err != nil || !own {
		return c, errors.Join(perr, err)
	}
	if err := t.unsetEndpoint(ctx, e); err != nil {
		return c, errors.Join(perr, err)
	}
	c.Add(harnesscfg.Change{Files: []string{serviceFile(e)}, Telemetry: true})
	return c, perr
}

// leftBehind es el error de una variable de Forge que no se puede quitar, o nil si no está.
func leftBehind(e harnesscfg.Env) error {
	p := serviceFile(e)
	f, err := textfile.Load(p, 0)
	if err != nil {
		return err
	}
	const undo = "ejecuta «opencode service unset env " + harnesscfg.EndpointVar + "»"
	d, err := jsonc.Parse(f.Data)
	if err != nil {
		_, err = e.Unreadable(p, f.Data, err, undo)
		return err
	}
	if !e.OwnURL(d.Text("env", harnesscfg.EndpointVar), "") {
		return nil
	}
	return &harnesscfg.ManualError{Path: p, Undo: undo, Err: ErrNoBinary}
}

// Interrupts dice si Remove cortaría ahora una respuesta.
func (t Tool) Interrupts(ctx context.Context, e harnesscfg.Env) (bool, error) {
	if own, err := t.own(ctx, e); err != nil || !own {
		return false, err
	}
	return t.busy(ctx)
}

// own dice si su servicio lleva la variable de Forge. Sin el fichero no hay nada que
// preguntarle.
func (t Tool) own(ctx context.Context, e harnesscfg.Env) (bool, error) {
	if _, err := os.Stat(serviceFile(e)); err != nil || t.Run == nil {
		return false, nil //nolint:nilerr // no está
	}
	current, err := t.endpoint(ctx)
	return e.OwnURL(current, ""), err
}

// busy dice si está respondiendo. Con el servicio parado no se le pregunta: arrancaría.
func (t Tool) busy(ctx context.Context) (bool, error) {
	s := Service(t)
	conn, running, err := s.Running(ctx)
	if err != nil || !running {
		return false, err
	}
	active, err := s.Active(ctx, conn)
	return len(active) > 0, err
}

func (t Tool) endpoint(ctx context.Context) (string, error) {
	out, err := t.Run(ctx, nil, "service", "get", "env", harnesscfg.EndpointVar)
	if err != nil {
		return "", fmt.Errorf("opencode service get env: %w", err)
	}
	return strings.TrimSpace(string(out)), nil
}

func (t Tool) setEndpoint(ctx context.Context, e harnesscfg.Env, current string) error {
	if current == "" {
		if err := textfile.Backup(serviceFile(e)); err != nil {
			return err
		}
	}
	if _, err := t.Run(ctx, nil, "service", "set", "env", harnesscfg.EndpointVar, e.URL("")); err != nil {
		return fmt.Errorf("opencode service set env: %w", err)
	}
	return nil
}

func (t Tool) unsetEndpoint(ctx context.Context, e harnesscfg.Env) error {
	if _, err := t.Run(ctx, nil, "service", "unset", "env", harnesscfg.EndpointVar); err != nil {
		return fmt.Errorf("opencode service unset env: %w", err)
	}
	return textfile.Settle(serviceFile(e), jsonc.Format)
}
