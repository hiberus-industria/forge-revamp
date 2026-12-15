# Fixtures de Redmine

Respuestas de la API REST de Redmine con datos inventados (nombres, emails, logins, asuntos, claves
e ids). Contrastadas con la forma real de la instancia (claves y tipos) por la sonda
`tools/redmine-probe/probe.py` el 2026-12-14: la instancia es anterior a 5.1, sus tareas no traen
`status.is_closed` y `/issue_statuses.json` solo lo trae en los estados cerrados. `issues.json`
mezcla tareas con y sin `is_closed` para probar los dos caminos.
Llevan los campos que Forge **no** lee (descripción, comentarios de las horas) para comprobar que el
traductor los descarta (D4).

| Fichero | Petición |
|---|---|
| `users-current.json` | `GET /users/current.json` |
| `projects-page-1.json`, `projects-page-2.json` | `GET /projects.json?offset=0&limit=100` y `offset=2` (total 3) |
| `memberships.json` | `GET /projects/412/memberships.json` (un grupo y dos usuarios) |
| `issues.json` | `GET /issues.json?project_id=412&set_filter=1&f[]=subproject_id&op[subproject_id]=!*&f[]=status_id&op[status_id]=*` (sin `is_closed` en una) |
| `issue-moved.json` | `GET /issues/4523.json` (tarea movida a otro proyecto) |
| `issue_statuses.json` | `GET /issue_statuses.json` (`is_closed` solo en los cerrados, como la instancia) |
| `time_entries.json` | `GET /time_entries.json?project_id=412&from&to` |
| `time-entry-created.json` | `POST /time_entries.json` sin `activity_id` (201; la actividad la pone Redmine, sonda W1) |
| `time-entry-invalid.json` | `POST /time_entries.json` rechazado (422, `errors`) |
