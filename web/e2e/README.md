# e2e de la SPA (Playwright)

Pruebas de aceptación contra el entorno local de `make dev` (Aspire): la SPA en `http://localhost:5173`, la API en `http://localhost:3000` y Keycloak con el realm de desarrollo (`deploy/keycloak/dev`). Entran como la usuaria de prueba `marta` (contraseña `forge`) y, antes de empezar, **borran todo lo suyo** (usos, horas y dispositivos) y siembran un catálogo de prueba: solo para el entorno local.

```
make dev                                   # en otra terminal
pnpm --filter @forge/web exec playwright install chromium   # la primera vez
export FORGE_E2E_DATABASE_URL="$(web/e2e/database-url.sh)"
pnpm --filter @forge/web e2e
```

- `timesheet.spec.ts` (P2.4b): Horas y Tu trabajo. `onboarding.spec.ts` (P2.4c): Primeros pasos; el CLI se simula con la API (alta del dispositivo, heartbeat con `backfill` e ingesta). `health.spec.ts` (P2.4d): Salud y la relectura como `marta` (manager) y el menú sin Salud como `ana` (sin rol de manager). `work-items.spec.ts` (P3.4b): `marta` y `ana` trabajan en la misma issue; Tu trabajo de otra persona solo para managers y «Otra persona» en Issues y la ficha. `projects.spec.ts` (P3.2a): Proyectos con personas e informe para `marta` y sin ellos para `ana`. `team.spec.ts` (P3.2b): el hallazgo de Equipo y «sin referencia» con 23 issues entregadas de prueba, y la comparación entre personas solo para `marta`; al acabar borra sus issues y los usos de las dos. Espera a que el worker impute y valore y rehace las vistas de la unidad de trabajo por SQL (`reporting.refresh` corre cada 5 min).
- El catálogo (proyecto, tareas de Redmine, repositorio e issues) va por SQL, porque en local no hay GitHub ni Redmine. Los usos entran por la API de ingesta con un dispositivo de la persona, así la imputación y la valoración corren en el worker.
- `database-url.sh` saca la URL de la BD `forge` del contenedor de Postgres que levanta Aspire.
- Variables: `FORGE_E2E_WEB` y `FORGE_E2E_API` si la SPA o la API no están en sus puertos de siempre.
