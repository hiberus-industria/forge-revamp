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

	"github.com/hiberus-industria/forge/cli/internal/control"
	claudecfg "github.com/hiberus-industria/forge/cli/internal/harnesscfg/claudecode"
	opencodecfg "github.com/hiberus-industria/forge/cli/internal/harnesscfg/opencode"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/vscode"
	"github.com/hiberus-industria/forge/cli/internal/installreg"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/update"
)

// Options es lo que se desinstala y dónde.
type Options struct {
	// Service es el entorno del servicio: centro Forge, binario, plataforma.
	Service service.Env
	// GOOS elige las rutas de VS Code y la forma de quitar los binarios.
	GOOS string
	// Purge borra además ~/forge.
	Purge bool
	// StopTimeout es lo que se espera a que el daemon pare (el supervisor de
	// Windows da 30 s al daemon antes de matarlo).
	StopTimeout time.Duration
}

// Report es lo que se hizo.
type Report struct {
	// StillRunning: algún proceso de Forge seguía en marcha al terminar la espera.
	StillRunning bool
	// Changed son los ficheros de configuración de los harnesses tocados.
	Changed []string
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

// Run desinstala. Sigue aunque falle un paso (se devuelven todos los
// errores juntos): una desinstalación a medias deja menos restos que una que
// se para en el primer fallo.
func Run(ctx context.Context, o Options) (Report, error) {
	var r Report
	var errs []error
	e := o.Service

	// 1. Servicio fuera (launchd y systemd además paran el receptor y el daemon) y
	// señal de parada para el resto (WSL bajo demanda, supervisor de Windows).
	errs = append(errs, service.Uninstall(ctx, e))
	if stopped, _ := service.Stopped(e); !stopped {
		errs = append(errs, control.Send(e.Forge, control.Stop))
		r.StillRunning = !waitStopped(ctx, e, o.StopTimeout)
	}

	// 2. Configuración de los harnesses.
	changed, err := removeHarnessConfig(e, o.GOOS)
	r.Changed = changed
	errs = append(errs, err)

	// 3. Binarios.
	r.Removed, r.Leftover, err = removeBinaries(e.Exe, o.GOOS == "windows")
	errs = append(errs, err)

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

func waitStopped(ctx context.Context, e service.Env, timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for {
		if stopped, err := service.Stopped(e); err == nil && stopped {
			return true
		}
		if time.Now().After(deadline) {
			return false
		}
		select {
		case <-ctx.Done():
			return false
		case <-time.After(200 * time.Millisecond):
		}
	}
}

// removeHarnessConfig quita lo que Forge puso en los harnesses: VS Code
// (settings de usuario y, en WSL, server-env-setup), la statusline de Claude
// Code (deja la de la persona si había) y el plugin de opencode.
func removeHarnessConfig(e service.Env, goos string) ([]string, error) {
	var changed []string
	var errs []error
	settings := vscode.SettingsPath(goos, e.UserHome, e.Getenv)
	if ok, err := vscode.RemoveSettings(settings, vscode.OutFile(goos, e.Forge.Root())); err != nil {
		errs = append(errs, err)
	} else if ok {
		changed = append(changed, settings)
	}
	if p, has := vscode.ServerEnvSetupPath(goos, e.UserHome, e.Getenv); has {
		if ok, err := vscode.RemoveServerEnv(p); err != nil {
			errs = append(errs, err)
		} else if ok {
			changed = append(changed, p)
		}
	}
	claudeDir := e.Getenv("CLAUDE_CONFIG_DIR")
	if claudeDir == "" {
		claudeDir = filepath.Join(e.UserHome, ".claude")
	}
	claude := claudecfg.SettingsPath(claudeDir)
	if ok, err := claudecfg.Remove(claude, claudecfg.PreviousPath(e.Forge.Root())); err != nil {
		errs = append(errs, err)
	} else if ok {
		changed = append(changed, claude)
	}
	xdg := e.Getenv("XDG_CONFIG_HOME")
	if xdg == "" {
		xdg = filepath.Join(e.UserHome, ".config")
	}
	plugin := opencodecfg.PluginDir(xdg)
	if ok, err := opencodecfg.Remove(plugin); err != nil {
		errs = append(errs, err)
	} else if ok {
		changed = append(changed, plugin)
	}
	return changed, errors.Join(errs...)
}

// removeBinaries borra forge, el supervisor de Windows y los .old de una
// actualización. En Windows (windows = true) el forge.exe en uso no se puede
// borrar, pero sí renombrar: queda como forge.exe.old (leftover).
func removeBinaries(exe string, windows bool) (removed, leftover []string, err error) {
	dir := filepath.Dir(exe)
	var errs []error
	rm := func(p string) bool {
		err := os.Remove(p)
		// En Windows el supervisor suelta su lock justo antes de salir: su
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
		rm(filepath.Join(dir, service.SupervisorName+update.OldSuffix))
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
	rm(exe + update.OldSuffix)
	return removed, leftover, errors.Join(errs...)
}
