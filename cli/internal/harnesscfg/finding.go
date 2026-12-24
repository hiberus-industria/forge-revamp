package harnesscfg

// Niveles de una comprobación de forge doctor.
const (
	CheckOK   = "ok"
	CheckWarn = "warn"
	CheckFail = "fail"
)

// Finding es una comprobación de forge doctor (08 § Comandos).
type Finding struct {
	// ID identifica la comprobación ("vscode.settings"); estable: viaja en el
	// heartbeat y el servidor lo usa en /admin/health.
	ID string
	// Status es CheckOK, CheckWarn o CheckFail.
	Status string
	// Code es el motivo en un código fijo, sin valores ("settings_missing").
	// Es lo único que viaja al servidor además de ID y Status.
	Code string
	// Title y Detail son el texto para la persona (es-ES). Detail puede
	// llevar rutas locales: no sale del equipo.
	Title, Detail string
	// Fix es el remedio sugerido.
	Fix string
	// Fixable: forge doctor --fix lo arregla (reaplica la configuración).
	Fixable bool
}
