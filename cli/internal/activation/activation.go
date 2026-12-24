package activation

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
	"github.com/hiberus-industria/forge/cli/internal/translate"
)

// Activation es lo que hace falta para activar un equipo. Quien la usa retiene antes el
// bloqueo (Lock).
type Activation struct {
	DB      *sql.DB
	Version string
	// Service deja el servicio al día y comprueba que el puerto atiende.
	Service func(ctx context.Context) error
	// Machine es el equipo y las herramientas que Forge configura en él. Se pide después de
	// Service, que puede elegir el puerto.
	Machine func(ctx context.Context) (harnesscfg.Env, []harnesscfg.Tool, error)
	Now     func() time.Time
}

// Lock retiene la activación de un centro: solo la hace uno a la vez, y nunca mientras el
// daemon lee con los recolectores. Espera hasta wait (0 = no espera) y, si no puede, da
// service.ErrLocked.
func Lock(ctx context.Context, h home.Home, wait time.Duration) (*service.Lock, error) {
	for end := time.Now().Add(wait); ; {
		lock, err := service.TryLock(h.ActivationLock())
		if !errors.Is(err, service.ErrLocked) || !time.Now().Before(end) {
			return lock, err
		}
		select {
		case <-ctx.Done():
			return nil, fmt.Errorf("wait for the activation lock: %w", ctx.Err())
		case <-time.After(100 * time.Millisecond):
		}
	}
}

// Request pide revisar todas las herramientas: lo que no termine quien lo pide lo sigue el
// daemon en cada pasada.
func (a Activation) Request(ctx context.Context) error {
	if err := Adopt(ctx, a.DB); err != nil {
		return err
	}
	r, err := LoadReport(ctx, a.DB)
	if err != nil {
		return err
	}
	for i := range r.Tools {
		r.Tools[i].Version = ""
	}
	if err := a.save(ctx, r); err != nil {
		return err
	}
	return errors.Join(a.set(ctx, versionKey, ""), statedb.Delete(ctx, a.DB, holdKey))
}

// Counting es quién cuenta el uso de un equipo donde la persona no quiere que se configure nada.
type Counting int

// Quién.
const (
	// Nobody: no hay ninguna herramienta configurada.
	Nobody Counting = iota
	// Collectors: los recolectores de un CLI anterior, como hasta ahora.
	Collectors
	// Tools: la telemetría de las que ya estaban configuradas.
	Tools
)

// Decline apunta que la persona no quiere que se configure nada: tampoco la próxima versión. Si el
// equipo ya se había activado no cambia nada, y las actualizaciones lo siguen poniendo al día.
func (a Activation) Decline(ctx context.Context) (Counting, error) {
	if err := Adopt(ctx, a.DB); err != nil {
		return Nobody, err
	}
	r, err := LoadReport(ctx, a.DB)
	if err != nil {
		return Nobody, err
	}
	if activated, err := a.anyActivated(ctx, r); err != nil || activated {
		return Tools, err
	}
	stage, err := Load(ctx, a.DB, a.Version)
	if err != nil {
		return Nobody, err
	}
	if stage.Collecting {
		return Collectors, hold(ctx, a.DB)
	}
	return Nobody, hold(ctx, a.DB)
}

// anyActivated dice si Forge ha activado alguna de las herramientas del informe, o si un corte dejó una
// a medias. Las que envían a otro sitio, las que esperan y las que han fallado no cuentan.
func (a Activation) anyActivated(ctx context.Context, r Report) (bool, error) {
	for _, t := range r.Tools {
		if _, known, err := lookup(ctx, a.DB, translate.ActivatedKey(t.Kind)); err != nil || known || t.Touching != nil {
			return err == nil, err
		}
	}
	return false, nil
}

// Run deja al día el servicio y, si el puerto atiende, las herramientas que falten a esta
// versión. El error es de Service, y con él no se toca ninguna.
func (a Activation) Run(ctx context.Context) (Report, error) {
	if err := a.OpenPort(ctx); err != nil {
		return Report{}, err
	}
	return a.Configure(ctx)
}

// OpenPort es la primera mitad de Run.
func (a Activation) OpenPort(ctx context.Context) error {
	err := a.Service(ctx)
	if errors.Is(err, service.ErrRelay) {
		return err
	}
	r, lerr := LoadReport(ctx, a.DB)
	if lerr != nil {
		return errors.Join(err, lerr)
	}
	port := ""
	if err != nil {
		port = err.Error()
	}
	if r.Port != port {
		r.Port = port
		return errors.Join(err, a.save(ctx, r))
	}
	return err
}

// Configure es la segunda, con el puerto ya atendiendo.
func (a Activation) Configure(ctx context.Context) (Report, error) {
	r, err := LoadReport(ctx, a.DB)
	if err != nil {
		return r, err
	}
	env, tools, err := a.Machine(ctx)
	if err != nil {
		return r, err
	}
	if err := env.Valid(); err != nil {
		return r, fmt.Errorf("configure tools: %w", err)
	}
	// Antes que ninguna herramienta: un corte aquí deja un rato sin contar, y después, el uso
	// contado dos veces.
	if err := a.set(ctx, sourceKey, telemetry); err != nil {
		return r, err
	}
	for _, t := range tools {
		if !t.Detect(env).Installed {
			r.Tools = slices.DeleteFunc(r.Tools, func(x Tool) bool { return x.Kind == t.Kind() })
			continue
		}
		if err := a.configure(ctx, env, t, &r); err != nil {
			return r, err
		}
	}
	if !slices.ContainsFunc(r.Tools, a.missing) {
		if err := a.set(ctx, versionKey, a.Version); err != nil {
			return r, err
		}
	}
	return r, a.save(ctx, r)
}

// configure pone al día una herramienta y apunta cómo queda. Que falle ella no es un error:
// queda en el informe, y siguen las demás.
func (a Activation) configure(ctx context.Context, env harnesscfg.Env, t harnesscfg.Tool, r *Report) error {
	x := r.tool(t.Kind())
	if !a.missing(*x) {
		return nil
	}
	if a.Now().Sub(x.At) > Shown { // lo que se contó de otra vez
		*x = Tool{Kind: x.Kind, Touching: x.Touching}
	}
	was := *x
	x.resume()
	before, err := t.Inspect(ctx, env)
	if err == nil && before.State != harnesscfg.Applied {
		// Se borra antes de activarla: tras un corte, una hora de otra vez haría pasar por
		// contado lo que se gastó mientras estuvo sin activar.
		if err := statedb.Delete(ctx, a.DB, translate.ActivatedKey(x.Kind)); err != nil {
			return err //nolint:wrapcheck // ya dice qué ajuste
		}
		// Y que habrá que reiniciarla, porque tras un corte aquí parecería que ya estaba.
		x.Restart, x.At = before.State == harnesscfg.Missing, a.Now().UTC()
	}
	x.Touching = fingerprints(t.Detect(env).Paths)
	if err := a.save(ctx, *r); err != nil {
		return err
	}
	c, err := t.Apply(ctx, env)
	x.Version, x.Touching = a.Version, nil
	x.apply(c, err)
	if x.State == "" {
		after, err := t.Inspect(ctx, env)
		x.settle(after, err, c.Telemetry)
	}
	if x.changed(was) {
		x.At = a.Now().UTC()
	}
	if x.State == Applied {
		if err := a.activated(ctx, x.Kind, c.Telemetry); err != nil {
			return err
		}
	}
	return a.save(ctx, *r)
}

// missing dice si a una herramienta le falta algo que Forge puede hacer solo.
func (a Activation) missing(t Tool) bool {
	return t.Version != a.Version || t.State == Waiting || t.State == Failed
}

// activated apunta la hora en que se activó una herramienta. Sin cambios y con una hora ya
// guardada, vale esa; sin ninguna, porque se perdió ~/forge o por un corte, la de ahora.
func (a Activation) activated(ctx context.Context, kind string, now bool) error {
	key := translate.ActivatedKey(kind)
	if _, known, err := lookup(ctx, a.DB, key); err != nil || known && !now {
		return err
	}
	return a.set(ctx, key, a.Now().UTC().Format(time.RFC3339Nano))
}

func (a Activation) set(ctx context.Context, key, value string) error {
	if err := statedb.Set(ctx, a.DB, key, value); err != nil {
		return fmt.Errorf("save activation: %w", err)
	}
	return nil
}
