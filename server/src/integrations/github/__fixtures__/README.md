# Fixtures de la ACL de GitHub

- `graphql-*.json`: respuestas de la API GraphQL con la consulta de `translator.ts` (`ISSUE_FIELDS`).
  La forma sale de una respuesta real de la organización (2026-12-14, `gh api graphql`), anonimizada
  (organización `acme`, repos y títulos inventados). Ninguna issue real tenía aún rama vinculada,
  reapertura ni campo «Redmine» relleno: esos nodos siguen el esquema público de GitHub
  (`linkedBranches.nodes.ref.name`, `ReopenedEvent { id createdAt }`,
  `ProjectV2ItemFieldNumberValue { number }`), comprobado contra la API real con la misma consulta.
- `rest-*.json`: `GET /installation/repositories` y `GET /repositories/{id}` (solo los campos que se leen).
- `webhook-*.json`: payloads de los eventos que dispara la App (documentación de webhooks de GitHub),
  recortados a los campos que lee Forge más algunos de contexto.
- `graphql-pull-requests-page.json` y `graphql-pull-request-not-found.json` (P3.1): PRs con la consulta
  `PULL_REQUEST_FIELDS`. La forma sale de una respuesta real de la organización (2026-12-15,
  `gh api graphql`), anonimizada. Ninguna PR real tenía aún revisiones ni evento «lista para
  revisión»: esos nodos siguen el esquema público de GitHub. La revisión con `body` y la pendiente
  prueban que la ACL no guarda cuerpos ni revisiones sin enviar.
- `rest-check-suites.json`, `rest-workflow-runs.json`, `rest-workflow-run-attempt-1.json`: CI de un
  SHA (`/commits/{sha}/check-suites`, `/actions/runs?head_sha=`, `/actions/runs/{id}/attempts/{n}`),
  con la forma de respuestas reales del 2026-12-15 recortada a los campos que lee Forge más
  `display_title` y `head_commit.message`, que no se guardan.
- `rest-issue-comment*.json`: comentarios de la PR (listado para buscar el marcador y alta).
