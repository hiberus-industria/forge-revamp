-- server-v0.10.0 leía con `from`/`to` y `user_id=me` sueltos, que el Redmine real ignora: guardó
-- días de horas ajenas y fuera de la ventana. Como `last_hours_on` nunca se atrasa, se vacía y la
-- siguiente pasada lo rellena con los filtros `f[]` (04-acl § Redmine).
UPDATE "catalog"."external_projects" SET "last_hours_on" = NULL;
