// Command forge es el CLI y daemon de Forge.
package main

import (
	"context"
	"os"

	"github.com/hiberus-industria/forge/cli/internal/cli"
)

// version la fija el build de release (-ldflags "-X main.version=…").
var version = "dev"

func main() {
	os.Exit(cli.Execute(context.Background(), version))
}
