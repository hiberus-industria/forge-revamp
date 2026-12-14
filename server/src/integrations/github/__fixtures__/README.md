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
