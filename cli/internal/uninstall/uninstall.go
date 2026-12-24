// Package uninstall deshace la instalación de Forge en el equipo (forge
// uninstall, 08 § Comandos): para el daemon y el receptor, quita el servicio, la
// configuración de los harnesses (solo lo que puso Forge: las copias de
// seguridad se quedan), los binarios y, en Windows, lo que registra
// install.ps1 (PATH del usuario y «Aplicaciones instaladas»). Conserva ~/forge (cola, cursores,
// credenciales) para reinstalar sin perder nada, salvo con Purge.
package uninstall

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/activation"
	"github.com/hiberus-industria/forge/cli/internal/control"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/installreg"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
	"github.com/hiberus-industria/forge/cli/internal/update"
)

// Options es lo que se desinstala y dónde.
type Options struct {
	// Service es el entorno del servicio: centro Forge, binario, plataforma.
	Service service.Env
	// GOOS elige la forma de quitar los binarios.
	GOOS string
	// Tools son las herramientas de las que se quita lo de Forge, y Harness, dónde están.
	Tools   []harnesscfg.Tool
	Harness harnesscfg.Env
	// Purge borra además ~/forge.
	Purge bool
	// StopTimeout es lo que se espera a que el daemon pare (el guardián da
	// 30 s al daemon antes de matarlo).
	StopTimeout time.Duration
	// LockTimeout es lo que se espera a que el daemon termine lo que esté activando.
	LockTimeout time.Duration
}

// Report es lo que se hizo.
type Report struct {
	// StillRunning: algún proceso de Forge seguía en marcha al terminar la espera.
	StillRunning bool
	// Changed son los ficheros de configuración de los harnesses tocados.
	Changed []string
	// ByHand es lo de Forge que queda en ellos y tiene que quitar la persona.
	ByHand []*harnesscfg.ManualError
	// Removed son los binarios borrados.
	Removed []string
	// Leftover son los binarios que no se pueden borrar en uso (Windows:
	// forge.exe renombrado a .old): la persona borra la carpeta.
	Leftover []string
	// Purged: ~/forge borrado.
	Purged bool
	// Registry es lo que se quitó del registro de Windows (install.ps1).
	Registry installreg.Report
}

// ErrByHand es que queda algo de Forge en Report.ByHand. Lo lee la persona.
var ErrByHand = errors.New("queda configuración de Forge que tienes que quitar a mano")

// Run desinstala. Sigue aunque falle un paso (se devuelven todos los
// errores juntos): una desinstalación a medias deja menos restos que una que
// se para en el primer fallo.
func Run(ctx context.Context, o Options) (Report, error) {
	var r Report
	var errs []error
	e := o.Service

	// Nadie activa nada mientras tanto: el daemon volvería a instalar el servicio a mitad. Sin el
	// bloqueo se sigue igual.
	activating, aerr := activation.Lock(ctx, e.Forge, o.LockTimeout)

	// 1. Servicio fuera (launchd y systemd además paran el receptor y el daemon) y
	// señal de parada para el resto (el guardián de Windows y de WSL).
	errs = append(errs, service.Uninstall(ctx, e))
	if stopped, _ := service.Stopped(e); !stopped {
		errs = append(errs, control.Send(e.Forge, control.Stop))
		r.StillRunning = !service.WaitStopped(ctx, e, o.StopTimeout)
	}
	// Con el bloqueo del guardián tomado, ningún comando forge (la statusline de una sesión
	// abierta) vuelve a lanzar nada antes de borrar los binarios.
	guard, lerr := service.TryLock(e.Forge.SupervisorLock())

	// 2. Configuración de los harnesses.
	changed, err := removeHarnessConfig(ctx, o)
	manual, rest := harnesscfg.ByHand(err)
	r.Changed, r.ByHand = changed, manual
	if errs = append(errs, rest...); len(manual) > 0 {
		errs = append(errs, ErrByHand)
	}

	// Con ~/forge se queda lo que decía de ellas: sin esto, tras reinstalar, Forge las daría por
	// configuradas y la versión siguiente las volvería a configurar sin que nadie lo pida.
	if err := deactivate(ctx, e); err != nil && !o.Purge {
		errs = append(errs, err)
	}

	// 3. Binarios.
	r.Removed, r.Leftover, err = removeBinaries(e.Exe, o.GOOS == "windows")
	errs = append(errs, err)
	if lerr == nil {
		_ = guard.Unlock()
	}
	if aerr == nil { // antes de borrar el centro: Windows no borra un fichero abierto
		_ = activating.Unlock()
	}

	// 4. Lo que registró install.ps1: carpeta en el PATH del usuario y entrada
	// de «Aplicaciones instaladas» (no-op fuera de Windows).
	r.Registry, err = installreg.Remove(filepath.Dir(e.Exe))
	errs = append(errs, err)

	// 5. El centro, solo con Purge y con todo parado (si no, volvería a
	// crearse).
	if o.Purge {
		if r.StillRunning {
			errs = append(errs, fmt.Errorf("forge still running: %s not removed", e.Forge.Root()))
		} else if err := os.RemoveAll(e.Forge.Root()); err != nil {
			errs = append(errs, fmt.Errorf("remove %s: %w", e.Forge.Root(), err))
		} else {
			r.Purged = true
		}
	}
	return r, errors.Join(errs...)
}

// deactivate apunta en state.db que ya no hay herramientas configuradas.
func deactivate(ctx context.Context, e service.Env) error {
	db, err := statedb.Open(ctx, e.Forge.StateDB())
	if err != nil {
		return err //nolint:wrapcheck // ya dice que es la base de datos
	}
	return errors.Join(activation.Deactivate(ctx, db), db.Close())
}

// removeHarnessConfig quita lo que Forge puso en cada herramienta. Sigue aunque una falle.
func removeHarnessConfig(ctx context.Context, o Options) ([]string, error) {
	var changed []string
	var errs []error
	for _, t := range o.Tools {
		c, err := t.Remove(ctx, o.Harness)
		changed = append(changed, c.Files...)
		if err != nil {
			errs = append(errs, fmt.Errorf("remove %s configuration: %w", harnesscfg.DisplayName(t.Kind()), err))
		}
	}
	return changed, errors.Join(errs...)
}

// removeBinaries borra forge, el guardián de Windows y los .old de las
// actualizaciones. En Windows (windows = true) el forge.exe en uso no se puede
// borrar, pero sí renombrar: queda como forge.exe.old (leftover).
func removeBinaries(exe string, windows bool) (removed, leftover []string, err error) {
	dir := filepath.Dir(exe)
	var errs []error
	rm := func(p string) bool {
		err := os.Remove(p)
		// En Windows el guardián suelta su lock justo antes de salir: su
		// .exe puede seguir en uso un instante.
		for i := 0; windows && err != nil && !errors.Is(err, fs.ErrNotExist) && i < 20; i++ {
			time.Sleep(100 * time.Millisecond)
			err = os.Remove(p)
		}
		switch {
		case err == nil:
			removed = append(removed, p)
			return true
		case errors.Is(err, fs.ErrNotExist):
			return true
		}
		errs = append(errs, fmt.Errorf("remove %s: %w", p, err))
		return false
	}
	if windows {
		rm(filepath.Join(dir, service.SupervisorName))
		for _, p := range update.OldBinaries(exe) {
			rm(p)
		}
		old := exe + update.OldSuffix
		if !rm(old) { // si sigue en uso, el forge.exe actual no tiene adónde ir
			return removed, leftover, errors.Join(errs...)
		}
		if err := os.Rename(exe, old); err != nil {
			errs = append(errs, fmt.Errorf("move %s aside: %w", exe, err))
		} else {
			leftover = append(leftover, old)
		}
		return removed, leftover, errors.Join(errs...)
	}
	rm(exe) // un binario en uso se puede borrar en macOS y Linux
	return removed, leftover, errors.Join(errs...)
}
