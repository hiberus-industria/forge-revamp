# e2e de la SPA (Playwright)

Pruebas de aceptación contra el entorno local de `make dev` (Aspire): la SPA en `http://localhost:5173`, la API en `http://localhost:3000` y Keycloak con el realm de desarrollo (`deploy/keycloak/dev`). Entran como `marta` (manager) y `ana` (sin ese rol), contraseña `forge`, y, antes de empezar, **limpian lo suyo** (borran usos y horas y revocan los dispositivos) y siembran un catálogo de prueba: solo para el entorno local.

```
make dev                                   # en otra terminal
pnpm --filter @forge/web exec playwright install chromium   # la primera vez
export FORGE_E2E_DATABASE_URL="$(web/e2e/database-url.sh)"
pnpm --filter @forge/web e2e
```

- Los e2e parten de una BD sin datos de demostración (los titulares de Equipo y Proyectos dependen de lo que haya): `node web/e2e/demo.ts --empty` la vacía.
- `timesheet.spec.ts` (P2.4b): Horas y Tu trabajo. `onboarding.spec.ts` (P2.4c): Primeros pasos; el CLI se simula con la API (alta del dispositivo y heartbeat). `health.spec.ts` (P2.4d): Salud y la relectura como `marta` (manager) y el menú sin Salud como `ana` (sin rol de manager); una herramienta que no envía telemetría, en Salud y en Ajustes (P4.4b); los usos rechazados (P5.5b), con la respuesta desde el navegador. `work-items.spec.ts` (P3.4b): `marta` y `ana` trabajan en la misma issue; Tu trabajo de otra persona solo para managers, «Otra persona» en Issues y la ficha, y la ficha de una issue sin usos (P4.6a). `projects.spec.ts` (P3.2a): Proyectos con personas e informe para `marta` y sin ellos para `ana`, y sin gasto por día si la API dice que no lo hay (P4.6a). `team.spec.ts` (P3.2b): el hallazgo de Equipo y «sin referencia» con 23 issues entregadas de prueba, y la comparación entre personas solo para `marta`; al acabar borra sus issues y los usos de las dos. Espera a que el worker impute y valore y rehace las vistas de la unidad de trabajo por SQL (`reporting.refresh` corre cada 5 min). `shell.spec.ts`: la barra lateral, la cabecera, el tema, el buscador y, en móvil, el menú y los filtros; no siembra nada. `load-failures.spec.ts` (P5.4a, P5.4b): que fallen `/v1/me` o la lectura del día no quita la pantalla ni lo que se escribe, «Reintentar» y la cuenta sin acceso; y, en la ficha de un proyecto, Catálogo, Ajustes, Cierre de mes, Horas y «Buscar», que lo que no se pudo leer se dice en vez de darse por vacío. Contesta los datos y los fallos desde el navegador, sin sembrar nada. `redmine-export.spec.ts` (P5.4c): en Horas, un envío que Forge repite no se da por rechazado, y quitar la clave de Redmine se confirma en un diálogo; tampoco siembra nada. `people.spec.ts` (P5.4d): Equipo y «Buscar» llevan a la semana de quien no ha entregado ninguna issue, e Issues abre por lo más reciente; tampoco siembra nada. `management.spec.ts` (P5.4e): los informes de un cliente archivado, el mes que bloquean los modelos en Catálogo y, en Ajustes, el dispositivo que nunca se ha conectado y el que no se conecta y además tiene una herramienta que no envía telemetría (P4.4b); el aviso de «Cambiar de cliente» si hay meses cerrados (P5.6b) y un mes cerrado anterior al lanzamiento, de solo lectura (P4.6a); tampoco siembra nada.
- El catálogo (proyecto, tareas de Redmine, repositorio e issues) va por SQL, porque en local no hay GitHub ni Redmine. Los usos entran por la API de ingesta con un dispositivo de la persona, así la imputación y la valoración corren en el worker.
- La ingesta rechaza los usos anteriores a `FORGE_LAUNCH_DATE` (D214): si esa fecha es de esta semana, los que se siembran en días anteriores no entran. Se arranca con `FORGE_LAUNCH_DATE=2026-09-01 make dev`.
- `database-url.sh` saca la URL de la BD `forge` del contenedor de Postgres que levanta Aspire.
- Variables: `FORGE_E2E_WEB` y `FORGE_E2E_API` si la SPA o la API no están en sus puertos de siempre, y `FORGE_AUDIT_DIR` para dejar las capturas en otra carpeta. Contra otra pila, `FORGE_E2E_DATABASE_URL` se pone a mano y la demo se lanza con `node web/e2e/demo.ts`: `make demo` y `database-url.sh` cogen el primer contenedor `postgres-*`, que puede ser el de otro `make dev`, y la siembra **borra** esa BD.
- `onboarding.spec.ts` comprueba también la guía de instalación en Ajustes. Sus fallos de lectura y de guardado se contestan desde el navegador, sin sembrar nada.

## Datos de demostración y auditoría visual

```
FORGE_LAUNCH_DATE=2026-09-01 make dev   # con meses anteriores que comparar y cerrar
make demo                               # BORRA la BD local y siembra un equipo de 8 personas; ~1 min
make audit                              # capturas y medidas de cada pantalla; ~2 min
```

- `demo.ts` lleva una semilla fija (cambia algo según la hora a la que se siembra, porque no hay usos en el futuro) y tiene la forma de los datos reales: títulos largos, prefijos de Redmine, nombres de equipo, ramas sin issue, modelos sin decidir y dispositivos que fallan. Solo acepta una BD en esta máquina. Los usos los imputa y valora el worker.
- `audit.ts [estado] [anchos] [light,dark]` recorre cada pantalla y sus estados (menú, filtros abiertos, detalle desplegado) y mide desbordes, textos cortados o solapados, contraste, escala tipográfica, objetivos para el dedo y errores de consola. Las capturas quedan en `web/e2e/.audit/`. Por partes se puede lanzar a la vez: `node web/e2e/audit.ts "^team" 390,768 light`.
- `shell.spec.ts`: la barra lateral se pliega y lo recuerda; al cambiar de pantalla la cabecera y el ancho no se mueven; `Ctrl K` lleva a cualquier sitio; en móvil, menú y filtros son paneles.
