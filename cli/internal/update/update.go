// Package update cambia el binario de Forge por la última versión publicada
// en el servidor (08 § Actualización): forge update y la auto-actualización
// del daemon cuando el heartbeat trae un minCliVersion mayor.
//
//  1. GET /v1/cli/versions → última versión.
//  2. /downloads/<v>/checksums.txt firmado con la clave ed25519 de Forge
//     (checksums.txt.sig, F117): sin firma válida no se instala nada.
//  3. El archivo de GoReleaser de este SO y arquitectura, con su SHA-256.
//  4. Sustitución: en macOS y Linux, rename atómico sobre el binario; en
//     Windows (un .exe en uso no se puede sobrescribir, pero sí renombrar)
//     forge.exe → forge.exe.old y el nuevo en su sitio, igual con
//     forge-daemon.exe. Los .old se borran en el siguiente arranque.
//  5. Señal de reinicio (internal/control): el daemon y el supervisor
//     terminan limpios y vuelven con el binario nuevo.
package update

import (
	"context"
	"crypto/ed25519"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/control"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/service"
)

// Errores esperados.
var (
	// ErrBusy: hay otra actualización en curso (forge update y el daemon a
	// la vez).
	ErrBusy = errors.New("another forge update is in progress")
	// ErrDevBuild: este binario no tiene versión (go run, make): no se
	// actualiza.
	ErrDevBuild = errors.New("development build: no version to compare")
)

// Updater actualiza los binarios de esta instalación.
type Updater struct {
	// Server es la URL del servidor de Forge (sin /v1).
	Server string
	HTTP   *http.Client
	// PublicKey verifica la firma de checksums.txt (por defecto, la de
	// Forge).
	PublicKey ed25519.PublicKey
	Home      home.Home
	// Exe es la ruta real del binario forge en uso; el supervisor de
	// Windows está a su lado.
	Exe string
	// GOOS y GOARCH eligen el archivo y la forma de sustituir.
	GOOS, GOARCH string
	// Current es la versión en uso.
	Current string
}

// Result es lo que hizo Run.
type Result struct {
	From, To string
	// Updated = se instaló una versión nueva (si no, ya era la última).
	Updated bool
}

// New prepara un Updater para este proceso.
func New(server string, h home.Home, current string, goos, goarch string) (Updater, error) {
	exe, err := service.Executable()
	if err != nil {
		return Updater{}, err
	}
	return Updater{
		Server: strings.TrimRight(server, "/"), HTTP: &http.Client{Timeout: 5 * time.Minute},
		PublicKey: PublicKey(), Home: h, Exe: exe, GOOS: goos, GOARCH: goarch, Current: current,
	}, nil
}

func (u Updater) source() source {
	return source{base: u.Server, http: u.HTTP, key: u.PublicKey}
}

// Versions consulta la última versión y la mínima.
func (u Updater) Versions(ctx context.Context) (Versions, error) {
	return u.source().versions(ctx)
}

// Newer dice si v es posterior a la versión en uso. Una compilación de
// desarrollo no se compara (ErrDevBuild).
func (u Updater) Newer(v string) (bool, error) {
	c, ok := collect.CompareVersions(u.Current, v)
	if !ok {
		if _, okv := collect.CompareVersions(v, v); okv {
			return false, ErrDevBuild
		}
		return false, fmt.Errorf("invalid version %q", v)
	}
	return c < 0, nil
}

// binaries son los binarios de la instalación: destino en disco y nombre en
// el archivo.
func (u Updater) binaries() []binary {
	if u.GOOS == "windows" {
		return []binary{
			{name: "forge.exe", target: u.Exe},
			{name: service.SupervisorName, target: filepath.Join(filepath.Dir(u.Exe), service.SupervisorName)},
		}
	}
	return []binary{{name: "forge", target: u.Exe}}
}

type binary struct{ name, target string }

// Run instala la última versión si es posterior a la actual y envía la señal
// de reinicio. Un fallo deja los binarios como estaban.
func (u Updater) Run(ctx context.Context) (Result, error) {
	res := Result{From: u.Current}
	lock, err := service.TryLock(u.Home.UpdateLock())
	if errors.Is(err, service.ErrLocked) {
		return res, ErrBusy
	}
	if err != nil {
		return res, err
	}
	defer func() { _ = lock.Unlock() }()
	CleanOld(u.Exe)

	v, err := u.Versions(ctx)
	if err != nil {
		return res, err
	}
	res.To = normalize(v.Latest)
	newer, err := u.Newer(v.Latest)
	if err != nil || !newer {
		return res, err
	}

	src := u.source()
	sums, err := src.checksums(ctx, v.Latest)
	if err != nil {
		return res, err
	}
	name := ArchiveName(v.Latest, u.GOOS, u.GOARCH)
	sum, ok := sums[name]
	if !ok {
		return res, fmt.Errorf("%s: %w", name, ErrNoAsset)
	}
	dir := filepath.Dir(u.Exe)
	archive, err := os.CreateTemp(dir, ".forge-download-*")
	if err != nil {
		return res, fmt.Errorf("create download file: %w", err)
	}
	defer func() {
		_ = archive.Close()
		_ = os.Remove(archive.Name())
	}()
	if err := src.download(ctx, v.Latest, name, sum, archive); err != nil {
		return res, err
	}

	bins := u.binaries()
	staged := map[string]string{}
	defer func() {
		for _, p := range staged {
			_ = os.Remove(p) // tras instalar ya no existen
		}
	}()
	names := make([]string, len(bins))
	for i, b := range bins {
		names[i] = b.name
	}
	err = extract(archive, u.GOOS == "windows", names, func(n string) (io.WriteCloser, error) {
		f, err := os.CreateTemp(dir, "."+n+".new-*")
		if err != nil {
			return nil, fmt.Errorf("create %s: %w", n, err)
		}
		staged[n] = f.Name()
		if err := f.Chmod(0o755); err != nil {
			_ = f.Close()
			return nil, fmt.Errorf("chmod %s: %w", n, err)
		}
		return f, nil
	})
	if err != nil {
		return res, err
	}
	if err := install(bins, staged, u.GOOS == "windows"); err != nil {
		return res, err
	}
	res.Updated = true
	if err := control.Send(u.Home, control.Restart); err != nil {
		return res, err
	}
	return res, nil
}

// OldSuffix es la extensión del binario sustituido en Windows.
const OldSuffix = ".old"

// install pone cada binario nuevo en su sitio. Con keepOld (Windows) el
// actual se renombra a .old antes; si algo falla, se deshace lo hecho.
func install(bins []binary, staged map[string]string, keepOld bool) error {
	var done []binary
	rollback := func() {
		for _, b := range done {
			if keepOld {
				_ = os.Remove(b.target)
				_ = os.Rename(b.target+OldSuffix, b.target)
			}
		}
	}
	for _, b := range bins {
		if keepOld {
			_ = os.Remove(b.target + OldSuffix) // de una actualización anterior
			if err := os.Rename(b.target, b.target+OldSuffix); err != nil && !errors.Is(err, os.ErrNotExist) {
				rollback()
				return fmt.Errorf("move %s aside: %w", b.target, err)
			}
		}
		if err := os.Rename(staged[b.name], b.target); err != nil {
			if keepOld {
				_ = os.Rename(b.target+OldSuffix, b.target)
			}
			rollback()
			return fmt.Errorf("install %s: %w", b.target, err)
		}
		delete(staged, b.name)
		done = append(done, b)
	}
	return nil
}

// CleanOld borra los .old de una actualización anterior junto a exe. Uno que
// siga en uso (el supervisor viejo aún no ha salido) se queda para el
// siguiente arranque.
func CleanOld(exe string) {
	dir := filepath.Dir(exe)
	for _, n := range []string{filepath.Base(exe), service.SupervisorName} {
		_ = os.Remove(filepath.Join(dir, n+OldSuffix))
	}
}
