// El corte de F4 (D214, docs/phases/phase-4.md § P4.6c): qué se borra, qué se pierde y el borrado, en
// una sola transacción. Vive en main/, el único sitio que puede conocer las tablas de todos los
// módulos. Se lanza a mano con `src/main/cutover.ts`; nunca es una migración.
import { type SQL, sql } from "drizzle-orm";
import { postgresAuditRecorder } from "../../shared/audit/postgres.ts";
import {
  appliedMigrations,
  type Database,
  expectedMigrations,
  type Transaction,
} from "../../shared/db/client.ts";
import {
  type AsyncResult,
  BUSINESS_TIME_ZONE,
  type Clock,
  type Day,
  dayOf,
  err,
  fromPromise,
  ok,
} from "../../shared/kernel/index.ts";

/** Lo que se vacía, con su nombre para quien lee la salida. */
export const DELETED_TABLES = {
  "usage.usage_events": "Usos",
  "usage.sessions": "Sesiones",
  "valuation.valuations": "Valoraciones",
  "valuation.pending_valuations": "Usos pendientes de valorar",
  "attribution.attributions": "Imputaciones",
  "attribution.manual_assignments": "Asignaciones hechas a mano",
  "attribution.active_contexts": "Contextos de forge use",
  "attribution.confirmed_days": "Días confirmados",
  "timesheets.daily_timesheets": "Días de Horas",
  "timesheets.timesheet_lines": "Líneas de Horas",
} as const;

/**
 * Lo que se conserva. Una tabla nueva tiene que estar aquí o en la lista de arriba: si no está en
 * ninguna, falla `cutover.test.ts`, para que alguien decida si se borra.
 */
export const KEPT_TABLES = {
  "identity.persons": "Personas",
  "identity.credentials": "Claves de Redmine (cifradas)",
  "identity.devices": "Dispositivos",
  "identity.device_status": "Último estado de cada dispositivo",
  "identity.resync_requests": "Peticiones de relectura",
  "identity.resync_request_devices": "Dispositivos de esas peticiones",
  "catalog.clients": "Clientes",
  "catalog.projects": "Proyectos",
  "catalog.external_projects": "Proyectos de Redmine",
  "catalog.project_members": "Miembros de los proyectos",
  "catalog.charge_codes": "Tareas",
  "catalog.external_refs": "Vínculos con Redmine",
  "catalog.project_time_entries": "Horas leídas de Redmine",
  "catalog.repositories": "Repositorios de GitHub",
  "catalog.branches": "Ramas",
  "catalog.work_items": "Issues",
  "catalog.work_item_branches": "Ramas de las issues",
  "catalog.work_item_events": "Historia de las issues",
  "catalog.change_requests": "PRs",
  "catalog.change_request_work_items": "Issues de las PRs",
  "catalog.change_request_reviews": "Revisiones de las PRs",
  "catalog.change_request_checks": "CI de las PRs",
  "catalog.webhook_deliveries": "Avisos recibidos de GitHub",
  "pricing.subscriptions": "Suscripciones",
  "pricing.subscription_unit_prices": "Precios por crédito",
  "pricing.models": "Modelos",
  "pricing.model_aliases": "Nombres de los modelos",
  "pricing.catalog_models": "Catálogo de models.dev",
  "pricing.price_versions": "Tarifas de los modelos",
  "pricing.fx_rates": "Tipos de cambio",
  "usage.channel_mappings": "Canales",
  "periods.periods": "Meses cerrados o reabiertos",
  "valuation.period_snapshots": "Gasto congelado de los meses cerrados",
  "valuation.period_snapshot_hours": "Horas congeladas de los meses cerrados",
  "timesheets.time_entry_exports": "Registro de lo enviado a Redmine",
  "reporting.pr_comments": "Comentarios de coste en las PRs",
  "shared.audit_log": "Auditoría",
  "shared.sweep_runs": "Últimas pasadas de los procesos",
  // Los usos nuevos llevan una transacción posterior al cursor: los barridos siguen donde estaban.
  "attribution.resolve_cursor": "Cursor de la imputación",
  "valuation.value_cursor": "Cursor de la valoración",
} as const;

type DeletedTable = keyof typeof DELETED_TABLES;
type KeptTable = keyof typeof KEPT_TABLES;

interface PersonDay {
  readonly personId: string;
  readonly person: string;
  readonly day: string;
}

/** Horas de un día confirmado que Redmine no tiene como deben: sin su día, no se envían nunca. */
interface UnsentHours extends PersonDay {
  readonly chargeCodeId: string;
  readonly task: string;
  readonly project: string;
  /** Número de la tarea en Redmine. */
  readonly taskNumber: string | null;
  /** Lo que Redmine debería tener; 0, que no haya entrada de Forge. */
  readonly hours: string;
  readonly status: "pending" | "failed";
  readonly errorKind: "transient" | "rejected" | null;
}

/** Lo que se pierde con el borrado y tiene que aceptar el usuario, también si no hay nada. */
export interface CutoverFindings {
  /** Meses anteriores al del corte sin cerrar: se quedan sin cierre ni informe (`AAAA-MM`). */
  readonly openMonths: readonly string[];
  readonly unsent: readonly UnsentHours[];
  /** Días pasados con uso sin confirmar, sin los de meses cerrados, que ya no se confirman. */
  readonly unconfirmed: readonly PersonDay[];
  /**
   * Días del propio día del corte confirmados o ya enviados a Redmine, también si se reabrieron después:
   * sus horas siguen allí y bajarían al confirmarlos otra vez.
   */
  readonly confirmedOnLaunchDay: readonly PersonDay[];
}

export interface CutoverReport extends CutoverFindings {
  /** Servidor y base (`host:puerto/base`), sin credenciales. */
  readonly target: string;
  /** Instante de la comprobación (ISO, UTC). */
  readonly checkedAt: string;
  /** Día para el que vale: el de la comprobación, en Madrid. */
  readonly day: string;
  readonly deleted: Readonly<Record<DeletedTable, number>>;
  readonly kept: Readonly<Record<KeptTable, number>>;
}

/** Por qué no se podría borrar ahora, mirando solo la base y la configuración. */
type CutoverBlocker =
  | { readonly kind: "not_launch_day"; readonly today: Day; readonly launch: Day | null }
  | { readonly kind: "schema_mismatch"; readonly applied: number; readonly expected: number }
  | { readonly kind: "already_done"; readonly day: string }
  | { readonly kind: "worker_running"; readonly connections: number };

export type CutoverRefusal =
  | CutoverBlocker
  /** Lo aceptado es de otra base. */
  | { readonly kind: "other_database"; readonly accepted: string; readonly target: string }
  /** Lo aceptado es de otro día. */
  | { readonly kind: "stale_check"; readonly accepted: string; readonly today: Day }
  /** El número de usos escrito a mano no es el de la comprobación. */
  | { readonly kind: "wrong_count"; readonly asked: number; readonly accepted: number }
  /** Los usos de esta base no son los que se contaron más los llegados después. */
  | {
      readonly kind: "unexpected_events";
      readonly accepted: number;
      readonly known: number;
      readonly total: number;
    }
  /** Ha aparecido algo que el usuario no aceptó. */
  | { readonly kind: "not_accepted"; readonly missing: CutoverFindings }
  /** No se consiguen los bloqueos, o alguien está a mitad de una orden. */
  | { readonly kind: "busy" };

/** Marca del corte en `audit_log`: solo se hace una vez. */
const CUTOVER_ACTION = "cutover.reset";

/** Lo que puede hacer esperar a la API: con una petición en curso basta de sobra. */
const LOCK_TIMEOUT = "5s";

/**
 * Usos que `check` pudo no ver aunque su hora de ingesta sea anterior: los de un lote que se estaba
 * guardando. Es el tope de un lote de la ingesta.
 */
const IN_FLIGHT_EVENTS = 500;

type Executor = Database | Transaction;

const table = (name: string): SQL => sql.raw(name);
const list = (names: readonly string[]): SQL => sql.raw(names.join(", "));
const tablesOf = <T extends string>(labels: Readonly<Record<T, string>>): T[] =>
  Object.keys(labels) as T[];

const countAll = async <T extends string>(
  ex: Executor,
  labels: Readonly<Record<T, string>>,
): Promise<Record<T, number>> => {
  const names = tablesOf(labels);
  const { rows } = await ex.execute<{ name: T; n: string }>(
    sql.join(
      names.map(
        (name) => sql`SELECT ${name}::text AS name, count(*)::text AS n FROM ${table(name)}`,
      ),
      sql` UNION ALL `,
    ),
  );
  const counts = new Map(rows.map((r) => [r.name, Number(r.n)]));
  return Object.fromEntries(names.map((name) => [name, counts.get(name) ?? 0])) as Record<
    T,
    number
  >;
};

const findings = async (ex: Executor, day: Day): Promise<CutoverFindings> => {
  const month = day.slice(0, 7);
  const openMonths = await ex.execute<{ period: string }>(sql`
    SELECT m.period FROM (
      SELECT period FROM usage.usage_events UNION SELECT period FROM periods.periods
    ) m
    LEFT JOIN periods.periods p ON p.period = m.period
    WHERE m.period < ${month} AND p.status IS DISTINCT FROM 'closed'
    ORDER BY 1`);
  const unsent = await ex.execute<UnsentHours & Record<string, unknown>>(sql`
    SELECT e.person_id AS "personId", coalesce(p.name, '') AS person, e.day::text AS day,
           e.charge_code_id AS "chargeCodeId", c.name AS task, pr.name AS project,
           (SELECT min(r.external_id) FROM catalog.external_refs r
             WHERE r.entity_type = 'charge_code' AND r.entity_id = c.id) AS "taskNumber",
           e.hours::text AS hours, e.status, e.error_kind AS "errorKind"
    FROM timesheets.time_entry_exports e
    JOIN timesheets.daily_timesheets d ON d.person_id = e.person_id AND d.day = e.day
    JOIN catalog.charge_codes c ON c.id = e.charge_code_id
    JOIN catalog.projects pr ON pr.id = c.project_id
    LEFT JOIN identity.persons p ON p.id = e.person_id
    WHERE d.status = 'confirmed' AND e.status IN ('pending', 'failed')
    ORDER BY 2, 3, 5, 4`);
  const unconfirmed = await ex.execute<PersonDay & Record<string, unknown>>(sql`
    SELECT u.person_id AS "personId", coalesce(p.name, '') AS person, u.day::text AS day
    FROM (
      SELECT DISTINCT person_id, (occurred_at AT TIME ZONE ${BUSINESS_TIME_ZONE})::date AS day
      FROM usage.usage_events
    ) u
    LEFT JOIN identity.persons p ON p.id = u.person_id
    WHERE u.day < ${day}::date
      AND NOT EXISTS (SELECT 1 FROM attribution.confirmed_days c
                      WHERE c.person_id = u.person_id AND c.day = u.day)
      AND NOT EXISTS (SELECT 1 FROM periods.periods m
                      WHERE m.period = to_char(u.day, 'YYYY-MM') AND m.status = 'closed')
    ORDER BY 2, 3, 1`);
  const confirmedOnLaunchDay = await ex.execute<PersonDay & Record<string, unknown>>(sql`
    SELECT c.person_id AS "personId", coalesce(p.name, '') AS person, c.day::text AS day
    FROM (
      SELECT person_id, day FROM attribution.confirmed_days
      UNION
      SELECT person_id, day FROM timesheets.time_entry_exports
      WHERE external_id IS NOT NULL AND status <> 'deleted'
    ) c
    LEFT JOIN identity.persons p ON p.id = c.person_id
    WHERE c.day >= ${day}::date
    ORDER BY 2, 3, 1`);
  return {
    openMonths: openMonths.rows.map((r) => r.period),
    unsent: unsent.rows,
    unconfirmed: unconfirmed.rows,
    confirmedOnLaunchDay: confirmedOnLaunchDay.rows,
  };
};

const schemaMismatch = async (
  ex: Executor,
): Promise<Extract<CutoverBlocker, { kind: "schema_mismatch" }> | null> => {
  const applied = await appliedMigrations(ex);
  const expected = expectedMigrations();
  return applied === expected ? null : { kind: "schema_mismatch", applied, expected };
};

/** Lo demás que impide borrar: el día, un corte ya hecho y el worker en marcha. */
const blockers = async (
  ex: Executor,
  today: Day,
  launch: Day | null,
): Promise<CutoverBlocker[]> => {
  const found: CutoverBlocker[] = [];
  if (launch !== today) found.push({ kind: "not_launch_day", today, launch });
  const done = await ex.execute<{ day: string }>(
    sql`SELECT entity_id AS day FROM shared.audit_log WHERE action = ${CUTOVER_ACTION} LIMIT 1`,
  );
  if (done.rows[0]) found.push({ kind: "already_done", day: done.rows[0].day });
  // El worker se conecta con su nombre, también pg-boss; este script, con otro. Las versiones anteriores
  // no daban el suyo, y pg-boss ponía `pgboss:<id>`: con una en marcha tampoco se borra.
  const worker = await ex.execute<{ n: string }>(sql`
    SELECT count(*)::text AS n FROM pg_stat_activity
    WHERE datname = current_database() AND (application_name = 'forge-worker' OR application_name LIKE 'pgboss%')`);
  const connections = Number(worker.rows[0]?.n);
  if (connections > 0) found.push({ kind: "worker_running", connections });
  return found;
};

export interface CutoverDeps {
  readonly db: Database;
  readonly clock: Clock;
  /** `host:puerto/base` a la que apunta `db`. */
  readonly target: string;
  /** `FORGE_LAUNCH_DATE` del contenedor. */
  readonly launch: Day | null;
}

const inspect = async (
  ex: Executor,
  { clock, target }: Pick<CutoverDeps, "clock" | "target">,
): Promise<CutoverReport> => {
  const at = clock.now();
  const day = dayOf(at);
  return {
    target,
    checkedAt: at.toISOString(),
    day,
    deleted: await countAll(ex, DELETED_TABLES),
    kept: await countAll(ex, KEPT_TABLES),
    ...(await findings(ex, day)),
  };
};

/**
 * Lo que se borraría y se perdería hoy, y lo que ahora mismo lo impediría. Una sola foto de solo
 * lectura: no bloquea a nadie. Vale con la versión anterior en marcha, antes de que la nueva migre.
 */
export const checkCutover = (
  deps: CutoverDeps,
): AsyncResult<{ report: CutoverReport; blockers: readonly CutoverBlocker[] }, CutoverRefusal> =>
  deps.db.transaction(
    async (tx) => {
      const schema = await schemaMismatch(tx);
      if (schema?.applied === 0) return err(schema);
      const report = await inspect(tx, deps);
      const others = await blockers(tx, report.day as Day, deps.launch);
      return ok({ report, blockers: [...(schema ? [schema] : []), ...others] });
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );

/** Lo de `now` que no está en `accepted`. */
const missingFrom = (now: CutoverFindings, accepted: CutoverFindings): CutoverFindings => {
  const without = <T>(items: readonly T[], known: readonly T[], key: (item: T) => string): T[] => {
    const keys = new Set(known.map(key));
    return items.filter((item) => !keys.has(key(item)));
  };
  const personDay = (d: PersonDay) => `${d.personId}|${d.day}`;
  return {
    openMonths: without(now.openMonths, accepted.openMonths, (m) => m),
    // Con otras horas, lo que se pierde es otra cosa. El estado del envío da igual.
    unsent: without(
      now.unsent,
      accepted.unsent,
      (e) => `${personDay(e)}|${e.chargeCodeId}|${e.hours}`,
    ),
    unconfirmed: without(now.unconfirmed, accepted.unconfirmed, personDay),
    confirmedOnLaunchDay: without(
      now.confirmedOnLaunchDay,
      accepted.confirmedOnLaunchDay,
      personDay,
    ),
  };
};

/**
 * Si los usos no son los contados en `check` más los llegados después. Los usos no se borran nunca,
 * así que no puede haber menos; y de los ingeridos antes de `check` solo puede haber de más un lote
 * que se estaba guardando. Otra base, u otra copia de esta, no cumple las dos.
 */
const unexpectedEvents = async (
  ex: Executor,
  accepted: CutoverReport,
  total: number,
): Promise<CutoverRefusal | null> => {
  const { rows } = await ex.execute<{ n: string }>(sql`
    SELECT count(*)::text AS n FROM usage.usage_events
    WHERE ingested_at <= ${accepted.checkedAt}::timestamptz`);
  const known = Number(rows[0]?.n);
  const counted = accepted.deleted["usage.usage_events"];
  return total < counted || known > counted + IN_FLIGHT_EVENTS
    ? { kind: "unexpected_events", accepted: counted, known, total }
    : null;
};

/**
 * Alguien a mitad de una orden de varios pasos (confirmar o reabrir un día, cerrar un mes): lleva un
 * bloqueo advisory y aún puede no haber tocado ninguna tabla. Si siguiera tras el borrado, confirmaría
 * un día sin líneas, y al enviarlo se borrarían sus horas de Redmine.
 */
const commandInProgress = async (ex: Executor): Promise<boolean> => {
  const { rows } = await ex.execute<{ busy: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM pg_locks l JOIN pg_database d ON d.oid = l.database
      WHERE d.datname = current_database() AND l.locktype = 'advisory' AND l.granted
        AND l.pid <> pg_backend_pid()
    ) AS busy`);
  return rows[0]?.busy === true;
};

/** `55P03`: no se consigue un bloqueo a tiempo; `40P01`: interbloqueo. Drizzle envuelve el error. */
const isBusy = (cause: unknown): boolean => {
  const codes = [cause, (cause as { cause?: unknown } | null)?.cause].map(
    (e) => (e as { code?: unknown } | null | undefined)?.code,
  );
  return codes.includes("55P03") || codes.includes("40P01");
};

/**
 * Borra, si todo es como lo aceptó el usuario. Con las tablas bloqueadas, repite las comprobaciones:
 * entre `check` y aquí la gente sigue trabajando. `TRUNCATE` sin `CASCADE`: si otra tabla dependiera
 * de estas, falla en vez de borrarla.
 */
export const resetForCutover = async (
  deps: CutoverDeps,
  accepted: CutoverReport,
  /** Los usos que el usuario dice que se borran: el número que enseñó `check`. */
  askedEvents: number,
): AsyncResult<CutoverReport, readonly CutoverRefusal[]> => {
  const { db, clock, launch, target } = deps;
  const run = () =>
    db.transaction(async (tx): AsyncResult<CutoverReport, readonly CutoverRefusal[]> => {
      // Antes de bloquear: con otro esquema, las tablas podrían ni existir.
      const schema = await schemaMismatch(tx);
      if (schema) return err([schema]);
      await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`));
      await tx.execute(
        sql`LOCK TABLE ${list([...tablesOf(DELETED_TABLES), "timesheets.time_entry_exports"])}
            IN ACCESS EXCLUSIVE MODE`,
      );
      if (await commandInProgress(tx)) return err([{ kind: "busy" }]);

      const report = await inspect(tx, deps);
      const today = report.day as Day;
      const blocked = await blockers(tx, today, launch);
      if (blocked.length > 0) return err(blocked);
      const refusals: CutoverRefusal[] = [];
      if (accepted.target !== target) {
        refusals.push({ kind: "other_database", accepted: accepted.target, target });
      }
      if (accepted.day !== today) {
        refusals.push({ kind: "stale_check", accepted: accepted.day, today });
      }
      const counted = accepted.deleted["usage.usage_events"];
      if (askedEvents !== counted) {
        refusals.push({ kind: "wrong_count", asked: askedEvents, accepted: counted });
      }
      const events = await unexpectedEvents(tx, accepted, report.deleted["usage.usage_events"]);
      if (events) refusals.push(events);
      const missing = missingFrom(report, accepted);
      if (Object.values(missing).some((items) => items.length > 0)) {
        refusals.push({ kind: "not_accepted", missing });
      }
      if (refusals.length > 0) return err(refusals);

      await tx.execute(sql`TRUNCATE ${list(tablesOf(DELETED_TABLES))}`);
      // Con los recuentos y sin nombres: lo que se pierde lo tiene quien lo aceptó.
      await postgresAuditRecorder(tx, clock).record({
        actorPersonId: null,
        action: CUTOVER_ACTION,
        entityType: "cutover",
        entityId: today,
        payload: { deleted: report.deleted },
      });
      return ok(report);
    });
  const done = await fromPromise(run, (cause) => cause);
  if (done.ok) return done.value;
  if (isBusy(done.error)) return err([{ kind: "busy" }]);
  throw done.error;
};
