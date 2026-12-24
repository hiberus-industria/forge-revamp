// Command forge-daemon es el guardián de Forge en Windows (08 § Servicio sin
// administrador): lo arranca la clave Run del usuario al iniciar sesión, se compila
// sin consola (-H=windowsgui), tiene el puerto de telemetría y mantiene en marcha el
// receptor y el daemon, que son «forge.exe», en la misma carpeta.
package main

import (
	"context"
	"os"
	"path/filepath"

	"github.com/hiberus-industria/forge/cli/internal/guard"
	"github.com/hiberus-industria/forge/cli/internal/service"
)

// version la fija el build de release (-ldflags "-X main.version=…").
var version = "dev"

func main() {
	// La ruta se fija al arrancar: tras forge update, en ella está el nuevo.
	self, err := service.Executable()
	if err == nil {
		err = guard.Main(context.Background(), version, filepath.Join(filepath.Dir(self), "forge.exe"), self)
	}
	if err != nil {
		// Sin consola: el error va al log si se pudo abrir; el código de
		// salida queda para quien lo lance a mano.
		os.Exit(1)
	}
}
