// Command forge es el CLI y daemon de Forge. En P1.1 solo existe el esqueleto;
// los comandos llegan en P1.3b y siguientes.
package main

import (
	"fmt"
	"os"
)

// version la fija el build de release (-ldflags "-X main.version=…").
var version = "dev"

func main() {
	if len(os.Args) > 1 && (os.Args[1] == "version" || os.Args[1] == "--version") {
		fmt.Println("forge", version)
		return
	}
	fmt.Fprintln(os.Stderr, "uso: forge version")
	os.Exit(2)
}
