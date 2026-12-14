-- D149: los candidatos guardan si están cerrados en Redmine y si agrupan subproyectos. La siguiente
-- pasada de catalog.syncRedmine los rellena.
ALTER TABLE "catalog"."external_projects" ADD COLUMN "closed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog"."external_projects" ADD COLUMN "has_children" boolean DEFAULT false NOT NULL;