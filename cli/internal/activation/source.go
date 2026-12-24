// Package activation pasa un equipo a la telemetría de las herramientas y la configura
// (12-telemetry.md § Activación, 08-cli.md § Actualización, paso 7). Un solo camino para
// forge setup, forge doctor --fix y el daemon tras actualizarse:
//
//	servicio → el puerto atiende → de aquí en adelante manda la telemetría → herramientas
//
// Dos ajustes de state.db dicen por dónde va, y basta con ellos para seguir tras un corte
// en cualquier punto:
//
//	usage_source  last_run_version     de dónde sale el uso        qué queda por hacer
//	(sin él) *    otra, o ninguna      los recolectores            todo
//	telemetry     otra, o ninguna      el diario de señales        configurar (algo de) las herramientas
//	telemetry     la que corre         el diario de señales        nada
//
//	* de un CLI anterior: en un equipo nuevo manda la telemetría desde el principio.
//
// Con un tercero, activation_on_hold, no queda nada por hacer con ninguna versión: es un equipo
// donde solo se ha iniciado sesión, la persona dijo que no o se desinstaló Forge. Lo quitan forge
// setup y forge doctor --fix.
//
// usage_source se escribe con el puerto ya atendiendo y antes de tocar ninguna
// herramienta: con el puerto cerrado siguen los recolectores, y nunca leen los dos. No hay
// vuelta atrás. Los recolectores y esta transición se borran con cli/internal/collect.
package activation

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/hiberus-industria/forge/cli/internal/statedb"
	"github.com/hiberus-industria/forge/cli/internal/translate"
)

// Ajustes de state.db.
const (
	sourceKey  = "usage_source"
	telemetry  = "telemetry"
	versionKey = "last_run_version"
	holdKey    = "activation_on_hold"
	reportKey  = "activation_report"
)

// Stage es por dónde va un equipo.
type Stage struct {
	// Collecting: el uso lo leen aún los recolectores.
	Collecting bool
	// Pending: a esta versión le falta algo por activar.
	Pending bool
}

// Load dice por dónde va el equipo para el CLI version.
func Load(ctx context.Context, db *sql.DB, version string) (Stage, error) {
	if isNew, err := untouched(ctx, db); err != nil || isNew {
		return Stage{}, err
	}
	source, _, err := lookup(ctx, db, sourceKey)
	if err != nil {
		return Stage{}, err
	}
	_, held, err := lookup(ctx, db, holdKey)
	if err != nil {
		return Stage{}, err
	}
	ran, _, err := lookup(ctx, db, versionKey)
	return Stage{Collecting: source != telemetry, Pending: !held && ran != version}, err
}

// Adopt apunta un equipo nuevo, donde no hay nada que relevar: las herramientas las activa forge
// setup, cuando la persona lo pide, y no una actualización. En los demás no hace nada.
func Adopt(ctx context.Context, db *sql.DB) error {
	if isNew, err := untouched(ctx, db); err != nil || !isNew {
		return err
	}
	return errors.Join(statedb.Set(ctx, db, sourceKey, telemetry), hold(ctx, db))
}

// Deactivate apunta que ya no hay ninguna herramienta configurada (forge uninstall). Quien reinstale
// decide otra vez: ni iniciar sesión ni otra versión activan nada. La fuente se queda como estaba,
// porque un equipo que ya pasó a la telemetría no vuelve a los recolectores.
func Deactivate(ctx context.Context, db *sql.DB) error {
	if err := Adopt(ctx, db); err != nil {
		return err
	}
	if err := hold(ctx, db); err != nil {
		return err
	}
	if _, err := db.ExecContext(ctx, "DELETE FROM settings WHERE key IN (?, ?) OR key GLOB ?", versionKey, reportKey, translate.ActivatedKey("*")); err != nil {
		return fmt.Errorf("forget the activation: %w", err)
	}
	return nil
}

// hold deja el equipo sin nada por hacer hasta que la persona lo pida.
func hold(ctx context.Context, db *sql.DB) error { return statedb.Set(ctx, db, holdKey, "true") }

// untouched dice si ningún daemon ha leído nada en este equipo. Los CLI anteriores a la
// telemetría dejaban la hora de su última pasada y, al empezar la primera, desde qué día leían.
func untouched(ctx context.Context, db *sql.DB) (bool, error) {
	for _, key := range []string{sourceKey, versionKey, holdKey, "daemon_last_pass_at", "backfill_since"} {
		if _, known, err := lookup(ctx, db, key); err != nil || known {
			return false, err
		}
	}
	return true, nil
}

func lookup(ctx context.Context, db *sql.DB, key string) (v string, ok bool, err error) {
	v, err = statedb.Get(ctx, db, key)
	if errors.Is(err, statedb.ErrNotFound) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("read activation: %w", err)
	}
	return v, true, nil
}
