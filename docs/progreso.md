# Progreso

> Documento vivo. Cada sesión lo lee al empezar y lo actualiza al terminar. Mantenerlo corto: lo cerrado se resume en una línea.

## Estado

| Paquete | Estado | Fecha | Notas |
|---|---|---|---|
| P0.1 Monorepo y contratos | ⏳ pendiente | | |
| P0.2 Servidor base, BD y auth | ⏳ | | |
| P0.3 SPA base y despliegue | ⏳ | | |
| P1.1 Núcleo CLI e ingesta | ⏳ | | |
| P1.2 Recolectores Claude Code y opencode | ⏳ | | |
| P1.3 Recolectores Copilot CLI y VS Code | ⏳ | | |
| P1.4 Daemon, servicio, instalador, setup, doctor | ⏳ | | |
| P2.1 Pricing y planes | ⏳ | | |
| P2.2 Valoración y asientos | ⏳ | | |
| P3.1 Catálogo y motor de atribución | ⏳ | | |
| P3.2 Bandeja SPA y catálogo | ⏳ | | |
| P3.3 TUI, statusline y toast | ⏳ | | 🚀 despliegue a los 7 tras este paquete |
| P4.1 Redmine | ⏳ | | |
| P4.2 GitHub App | ⏳ | | |
| P4.3 Coste por PR | ⏳ | | |
| P5.1 Dashboards | ⏳ | | |
| P5.2 Cierre e informe cliente | ⏳ | | |

Leyenda: ⏳ pendiente · 🔨 en curso · ✅ hecho · ⛔ bloqueado

## Sesión en curso

- Paquete:
- Plan (3-7 pasos):
- Siguiente paso concreto:

## Decisiones tomadas durante la implementación

(Formato: fecha · paquete · decisión · motivo. Si contradice un doc de arquitectura, actualizar también ese doc.)

## Dudas abiertas

- [x] P1.3 · Conversión `nano_aiu` → créditos: créditos = nano/1e9, USD = nano/1e11 (verificado: docs GitHub + opencode + 1742/1742 filas locales). Ver 04-acl.
- [x] P1.3 · VS Code: repo/rama en span `invoke_agent`; fallback `workspaceStorage`; WSL vía `server-env-setup`. Ver 04-acl. Quedan 4 comprobaciones con ficheros reales (listadas en 04-acl).
- [x] P1.2 · Esquema `opencode.db` v2 verificado (tablas, JSON paths, completitud, WAL, query incremental). opencode no guarda rama → regla de 15 min. Ver 04-acl.
- [ ] Dominio público de Forge en Hetzner (pendiente de definir por el equipo).
- [ ] Datos de acceso de la GitHub App (crear la App en la organización antes de P4.2).

## Verificaciones manuales de instalación (P1.4)

| SO | Instalación | Servicio tras reinicio | doctor ✓ |
|---|---|---|---|
| macOS | | | |
| Windows | | | |
| WSL2 | | | |
| Linux | | | |
