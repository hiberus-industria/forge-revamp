# Fixtures de Redmine

Respuestas de la API REST de Redmine 5.x con la forma documentada de la API, con datos inventados
(nombres, emails, logins, asuntos, claves e ids). Pendiente de contrastarlas con la instancia real
(`docs/progress.md` › Dudas abiertas).
Llevan los campos que Forge **no** lee (descripción, comentarios de las horas) para comprobar que el
traductor los descarta (D4).

| Fichero | Petición |
|---|---|
| `users-current.json` | `GET /users/current.json` |
| `projects-page-1.json`, `projects-page-2.json` | `GET /projects.json?offset=0&limit=100` y `offset=2` (total 3) |
| `memberships.json` | `GET /projects/412/memberships.json` (un grupo y dos usuarios) |
| `issues.json` | `GET /issues.json?project_id=412&subproject_id=!*&status_id=*` (sin `is_closed` en una) |
| `issue-moved.json` | `GET /issues/4523.json` (tarea movida a otro proyecto) |
| `issue_statuses.json` | `GET /issue_statuses.json` |
| `time_entries.json` | `GET /time_entries.json?project_id=412&from&to` |
