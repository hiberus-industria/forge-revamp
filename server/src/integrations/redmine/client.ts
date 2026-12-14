// Cliente de la API REST de Redmine con la clave personal de cada persona (D18): cabecera
// `X-Redmine-API-Key`, listados recorridos enteros (`offset` y `limit=100` hasta `total_count`,
// 04 § Paginación) y peticiones en serie. Ante 429/503 con `Retry-After` corto espera y repite una
// vez (D146); el resto de reintentos los hace pg-boss por job (D138).
import { setTimeout as sleep } from "node:timers/promises";
import type {
  TaskLookup,
  TrackerError,
  TrackerSession,
  WorkTracker,
} from "../../modules/catalog/index.ts";
import type { TrackerAccounts, TrackerVerifyError } from "../../modules/identity/index.ts";
import {
  type AsyncResult,
  type Day,
  err,
  fromPromise,
  ok,
  type Result,
} from "../../shared/kernel/index.ts";
import { EXTERNAL_CALL_TIMEOUT_MS } from "../http/fetch-text.ts";
import {
  type ClosedStatuses,
  needsStatuses,
  type Page,
  type TranslateError,
  translateCurrentUser,
  translateIssue,
  translateIssues,
  translateMemberships,
  translateProjects,
  translateStatuses,
  translateTimeEntries,
} from "./translator.ts";

const PAGE_SIZE = 100;
/** Una página de 100 elementos ocupa unas decenas de KB; el límite solo corta respuestas absurdas. */
const MAX_BYTES = 16 * 1024 * 1024;
/** Espera máxima que se acepta de `Retry-After` antes de repetir (más larga: falla y reintenta pg-boss). */
const MAX_RETRY_AFTER_S = 30;
/** Tope de páginas por listado: 100 000 elementos. */
const MAX_PAGES = 1000;

export interface RedmineOptions {
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  /** Espera entre reintentos (los tests la anulan). */
  readonly sleep?: (ms: number) => Promise<unknown>;
}

type HttpResult =
  | { readonly kind: "ok"; readonly body: unknown }
  | { readonly kind: "status"; readonly status: number };

const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const retryAfterMs = (header: string | null): number | null => {
  if (header === null) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return seconds <= MAX_RETRY_AFTER_S ? seconds * 1000 : null;
  const at = Date.parse(header);
  if (Number.isNaN(at)) return null;
  const ms = at - Date.now();
  return ms <= MAX_RETRY_AFTER_S * 1000 ? Math.max(0, ms) : null;
};

const httpGet = (opts: RedmineOptions) => {
  const base = opts.baseUrl.replace(/\/+$/, "");
  const doFetch = opts.fetch ?? fetch;
  const wait = opts.sleep ?? sleep;
  const once = async (
    url: string,
    secret: string,
  ): AsyncResult<HttpResult & { retryAfter?: number | null }, TrackerError> => {
    const res = await fromPromise(
      doFetch(url, {
        headers: {
          Accept: "application/json",
          "X-Redmine-API-Key": secret,
          "User-Agent": "forge-server",
        },
        redirect: "error",
        signal: AbortSignal.timeout(opts.timeoutMs ?? EXTERNAL_CALL_TIMEOUT_MS),
      }),
      (e): TrackerError => ({ kind: "unavailable", reason: reasonOf(e) }),
    );
    if (!res.ok) return res;
    const response = res.value;
    if (!response.ok) {
      await response.body?.cancel();
      return ok({
        kind: "status",
        status: response.status,
        retryAfter: retryAfterMs(response.headers.get("retry-after")),
      });
    }
    if (Number(response.headers.get("content-length") ?? "0") > MAX_BYTES) {
      await response.body?.cancel();
      return err({ kind: "unavailable", reason: "respuesta demasiado grande" });
    }
    const body = await fromPromise(
      response.json() as Promise<unknown>,
      (e): TrackerError => ({ kind: "unavailable", reason: `JSON: ${reasonOf(e)}` }),
    );
    return body.ok ? ok({ kind: "ok", body: body.value }) : body;
  };
  return async (
    path: string,
    query: Query,
    secret: string,
  ): AsyncResult<HttpResult, TrackerError> => {
    const url = `${base}${path}?${new URLSearchParams(query.map(([k, v]): [string, string] => [k, v])).toString()}`;
    const first = await once(url, secret);
    if (!first.ok || first.value.kind === "ok") return first;
    const { status, retryAfter } = first.value;
    if ((status === 429 || status === 503) && retryAfter != null) {
      await wait(retryAfter);
      return once(url, secret);
    }
    return first;
  };
};

/** Error de lectura de un listado o recurso: 401, 403/404 o el resto. */
const statusError = (status: number): TrackerError =>
  status === 401
    ? { kind: "unauthorized" }
    : status === 403 || status === 404
      ? { kind: "forbidden" }
      : { kind: "unavailable", reason: `HTTP ${status}` };

type Query = readonly (readonly [string, string])[];

/**
 * Filtro de fechas en la sintaxis de consultas de Redmine (`f[]`, `op[]`, `v[]`): la instancia de
 * Hiberus ignora `from`/`to`, `spent_on=><…` y `user_id` sueltos y solo respeta esta (D148).
 */
const spentBetween = (from: Day, to: Day): Query => [
  ["set_filter", "1"],
  ["f[]", "spent_on"],
  ["op[spent_on]", "><"],
  ["v[spent_on][]", from],
  ["v[spent_on][]", to],
];

/**
 * Sin los hijos del proyecto: Redmine los incluye por defecto y la instancia de Hiberus ignora
 * `subproject_id` suelto (sondas S1-T y S1-H). Los proyectos de Redmine son independientes (D80).
 */
const withoutSubprojects: Query = [
  ["f[]", "subproject_id"],
  ["op[subproject_id]", "!*"],
];

/** Red de seguridad: descarta lo que Redmine devuelva de otro proyecto (un subproyecto). */
const ownProject = async <T extends { readonly projectExternalId: string }>(
  projectId: string,
  read: AsyncResult<T[], TrackerError>,
): AsyncResult<T[], TrackerError> => {
  const r = await read;
  return r.ok ? ok(r.value.filter((e) => e.projectExternalId === projectId)) : r;
};

/** Red de seguridad: descarta lo que Redmine devuelva fuera de la ventana pedida. */
const within = async <T extends { readonly day: Day }>(
  from: Day,
  to: Day,
  read: AsyncResult<T[], TrackerError>,
): AsyncResult<T[], TrackerError> => {
  const r = await read;
  return r.ok ? ok(r.value.filter((e) => e.day >= from && e.day <= to)) : r;
};

const invalid = (e: TranslateError): TrackerError => ({ kind: "unavailable", reason: e.reason });

export const redmineTracker = (opts: RedmineOptions): WorkTracker => {
  const get = httpGet(opts);
  return {
    session(secret) {
      let statuses: ClosedStatuses | null = null;
      const closedStatuses = async (): AsyncResult<ClosedStatuses, TrackerError> => {
        if (statuses) return ok(statuses);
        const res = await get("/issue_statuses.json", [], secret);
        if (!res.ok) return res;
        if (res.value.kind === "status") return err(statusError(res.value.status));
        const parsed = translateStatuses(res.value.body);
        if (!parsed.ok) return err(invalid(parsed.error));
        statuses = parsed.value;
        return ok(statuses);
      };

      const all = async <T>(
        path: string,
        query: Query,
        translate: (body: unknown) => AsyncResult<Page<T>, TrackerError>,
      ): AsyncResult<T[], TrackerError> => {
        const items: T[] = [];
        for (let offset = 0, pages = 0; pages < MAX_PAGES; pages += 1) {
          const res = await get(
            path,
            [...query, ["offset", String(offset)], ["limit", String(PAGE_SIZE)]],
            secret,
          );
          if (!res.ok) return res;
          if (res.value.kind === "status") return err(statusError(res.value.status));
          const page = await translate(res.value.body);
          if (!page.ok) return page;
          items.push(...page.value.items);
          offset += page.value.received;
          if (page.value.received === 0 || offset >= page.value.totalCount) return ok(items);
        }
        return err({ kind: "unavailable", reason: `${path}: más de ${MAX_PAGES} páginas` });
      };

      const sync =
        <T>(translate: (body: unknown) => Result<Page<T>, TranslateError>) =>
        async (body: unknown): AsyncResult<Page<T>, TrackerError> => {
          const r = translate(body);
          return r.ok ? r : err(invalid(r.error));
        };

      const withStatuses = async <T>(
        body: unknown,
        translate: (body: unknown, closed: ClosedStatuses) => Result<T, TranslateError>,
      ): AsyncResult<T, TrackerError> => {
        let closed: ClosedStatuses = new Set();
        if (needsStatuses(body)) {
          const s = await closedStatuses();
          if (!s.ok) return s;
          closed = s.value;
        }
        const r = translate(body, closed);
        return r.ok ? r : err(invalid(r.error));
      };

      const session: TrackerSession = {
        projects: () => all("/projects.json", [], sync(translateProjects)),
        members: (projectId) =>
          all(
            `/projects/${encodeURIComponent(projectId)}/memberships.json`,
            [],
            sync(translateMemberships),
          ),
        // Abiertas y cerradas, sin subproyectos: la instancia ignora `status_id` y `subproject_id`
        // sueltos y solo respeta la sintaxis de filtros (D148).
        tasks: (projectId) =>
          ownProject(
            projectId,
            all(
              "/issues.json",
              [
                ["project_id", projectId],
                ["set_filter", "1"],
                ...withoutSubprojects,
                ["f[]", "status_id"],
                ["op[status_id]", "*"],
                ["sort", "id"],
              ],
              (body) => withStatuses(body, translateIssues),
            ),
          ),
        async task(taskId): AsyncResult<TaskLookup, TrackerError> {
          const res = await get(`/issues/${encodeURIComponent(taskId)}.json`, [], secret);
          if (!res.ok) return res;
          if (res.value.kind === "status") {
            if (res.value.status === 404) return ok({ kind: "gone" });
            if (res.value.status === 403) return ok({ kind: "hidden" });
            return err(statusError(res.value.status));
          }
          const task = await withStatuses(res.value.body, translateIssue);
          return task.ok ? ok({ kind: "found", task: task.value }) : task;
        },
        timeEntries: (projectId, from: Day, to: Day) =>
          ownProject(
            projectId,
            within(
              from,
              to,
              all(
                "/time_entries.json",
                [["project_id", projectId], ...spentBetween(from, to), ...withoutSubprojects],
                sync(translateTimeEntries),
              ),
            ),
          ),
        ownTimeEntries: (from: Day, to: Day) =>
          within(
            from,
            to,
            all(
              "/time_entries.json",
              [
                ...spentBetween(from, to),
                ["f[]", "user_id"],
                ["op[user_id]", "="],
                ["v[user_id][]", "me"],
              ],
              sync(translateTimeEntries),
            ),
          ),
      };
      return session;
    },
  };
};

/** Comprobación de una clave al guardarla (`GET /users/current.json`, D120). */
export const redmineAccounts = (opts: RedmineOptions): TrackerAccounts => {
  const get = httpGet(opts);
  return {
    async whoAmI(secret) {
      const res = await get("/users/current.json", [], secret);
      if (!res.ok) {
        return err<TrackerVerifyError>({
          kind: "unavailable",
          reason: res.error.kind === "unavailable" ? res.error.reason : res.error.kind,
        });
      }
      if (res.value.kind === "status") {
        return err<TrackerVerifyError>(
          res.value.status === 401 || res.value.status === 403
            ? { kind: "invalid_key" }
            : { kind: "unavailable", reason: `HTTP ${res.value.status}` },
        );
      }
      const account = translateCurrentUser(res.value.body);
      return account.ok
        ? account
        : err<TrackerVerifyError>({ kind: "unavailable", reason: account.error.reason });
    },
  };
};
