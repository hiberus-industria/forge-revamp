import { text, timestamp, uuid } from "drizzle-orm/pg-core";
import { reportingSchema } from "../../../../shared/db/schemas.ts";

const tz = { withTimezone: true } as const;

/**
 * Comentario de coste de cada PR (D33, D116): única tabla que escribe reporting. `body_hash` evita
 * editar el comentario si no cambió nada.
 */
export const prComments = reportingSchema.table("pr_comments", {
  changeRequestId: uuid("change_request_id").primaryKey(),
  externalCommentId: text("external_comment_id").notNull(),
  bodyHash: text("body_hash").notNull(),
  updatedAt: timestamp("updated_at", tz).notNull(),
});
