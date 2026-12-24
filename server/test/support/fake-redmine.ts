// Redmine falso para los tests: un `fetch` que responde como la API REST a partir de los fixtures
// de `integrations/redmine/__fixtures__`, con un estado que el test cambia (tareas cerradas,
// borradas o movidas, miembros y horas que desaparecen…).
import { readFixture } from "./pricing.ts";

const fixture = <T>(name: string): T =>
  JSON.parse(readFixture(`redmine/__fixtures__/${name}`)) as T;

type Json = Record<string, unknown>;
type Issue = Json & { id: number; project: { id: number; name?: string } };
type Entry = Json & { id: number; project: { id: number } };
type Membership = Json & { user?: { id: number }; group?: { id: number } };

export interface FakeRedmineState {
  /** Clave → usuario de `/users/current.json`; una clave que no está da 401. */
  users: Map<string, Json>;
  /** Proyectos que ve cada clave. */
  projects: Map<string, Json[]>;
  memberships: Map<number, Membership[]>;
  /** Todas las tareas, por id (el proyecto lo dice la propia tarea). */
  issues: Map<number, Issue>;
  /** Tareas que existen pero cada clave no ve: 403 al pedirlas y fuera de los listados. */
  hiddenIssues: Map<string, Set<number>>;
  entries: Entry[];
  /** Horas que cada clave no ve: no salen en sus listados. */
  hiddenEntries: Map<string, Set<number>>;
  /** Proyectos cuyas horas da 403 con cada clave. */
  noTimeAccess: Map<string, Set<number>>;
  /** Respuestas forzadas por ruta (p. ej. 503 con Retry-After). */
  failures: Map<string, { status: number; retryAfter?: string; times: number }>;
  requests: string[];
  /** Subproyectos de cada proyecto: sus tareas y horas salen en el padre salvo `f[]=subproject_id`. */
  children: Map<number, number[]>;
  /** Ignora también los filtros `f[]` (para probar la red de seguridad del cliente). */
  ignoreFilters?: boolean;
  /** Escrituras recibidas (`POST`/`PUT`/`DELETE`) con su cuerpo. */
  writes: { method: string; path: string; body: Json | null }[];
  /** Tareas en las que Redmine no deja imputar (422, como una tarea cerrada). */
  rejectIssues: Set<number>;
  /**
   * Escrituras que Redmine aplica pero cuya respuesta se pierde (`"POST /time_entries.json"` →
   * veces): el cliente ve un error de red.
   */
  lostResponses: Map<string, number>;
  nextEntryId: number;
}

export const ANA_KEY = "0123456789abcdef0123456789abcdef01234567";

export const fakeRedmineState = (): FakeRedmineState => {
  const ana = fixture<{ user: Json }>("users-current.json").user;
  const page1 = fixture<{ projects: Json[] }>("projects-page-1.json").projects;
  const page2 = fixture<{ projects: Json[] }>("projects-page-2.json").projects;
  const issues = fixture<{ issues: Issue[] }>("issues.json").issues;
  return {
    users: new Map([[ANA_KEY, ana]]),
    projects: new Map([[ANA_KEY, [...page1, ...page2]]]),
    memberships: new Map([
      [412, fixture<{ memberships: Membership[] }>("memberships.json").memberships],
    ]),
    issues: new Map(issues.map((i) => [i.id, i])),
    hiddenIssues: new Map(),
    entries: fixture<{ time_entries: Entry[] }>("time_entries.json").time_entries,
    hiddenEntries: new Map(),
    noTimeAccess: new Map(),
    failures: new Map(),
    requests: [],
    children: new Map(),
    writes: [],
    rejectIssues: new Set(),
    lostResponses: new Map(),
    nextEntryId: 90001,
  };
};

/** Escritura de horas como la instancia (sonda W1–W4): sin actividad, la pone Redmine. */
const writeEntry = (
  state: FakeRedmineState,
  key: string,
  method: string,
  path: string,
  body: Json | null,
): Response => {
  const me = state.users.get(key);
  const one = /^\/time_entries\/(\d+)\.json$/.exec(path);
  if (method === "POST" && path === "/time_entries.json") {
    const input = (body?.time_entry ?? {}) as Json;
    const issue = state.issues.get(Number(input.issue_id));
    if (!issue || state.rejectIssues.has(issue.id)) {
      return json(fixture("time-entry-invalid.json"), 422);
    }
    const entry: Entry = {
      id: state.nextEntryId++,
      project: { id: issue.project.id },
      issue: { id: issue.id },
      user: { id: me?.id },
      activity: { id: 9, name: "Desarrollo" },
      hours: input.hours,
      comments: input.comments ?? "",
      spent_on: input.spent_on,
    };
    state.entries.push(entry);
    return json({ time_entry: entry }, 201);
  }
  if (one && (method === "PUT" || method === "DELETE")) {
    const index = state.entries.findIndex((e) => e.id === Number(one[1]));
    if (index < 0) return new Response("", { status: 404 });
    const entry = state.entries[index] as Entry;
    if ((entry.user as { id: number }).id !== me?.id) return new Response("", { status: 403 });
    if (method === "DELETE") state.entries.splice(index, 1);
    else Object.assign(entry, (body?.time_entry ?? {}) as Json);
    return new Response(null, { status: 204 });
  }
  return new Response("", { status: 404 });
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const paged = (key: string, all: unknown[], query: URLSearchParams) => {
  const offset = Number(query.get("offset") ?? 0);
  const limit = Number(query.get("limit") ?? 25);
  return json({ [key]: all.slice(offset, offset + limit), total_count: all.length, offset, limit });
};

/** `fetch` de la instancia falsa en `baseUrl`. `pageSize` fuerza páginas más pequeñas. */
export const fakeRedmineFetch =
  (state: FakeRedmineState, opts: { pageSize?: number } = {}): typeof fetch =>
  async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input : input.url,
    );
    const key = new Headers(init?.headers).get("x-redmine-api-key") ?? "";
    state.requests.push(decodeURIComponent(`${url.pathname}${url.search}`));
    const forced = state.failures.get(url.pathname);
    if (forced && forced.times > 0) {
      forced.times -= 1;
      return new Response("", {
        status: forced.status,
        headers: forced.retryAfter ? { "retry-after": forced.retryAfter } : {},
      });
    }
    if (!state.users.has(key)) return new Response("", { status: 401 });
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Json) : null;
      state.writes.push({ method, path: url.pathname, body });
      const response = writeEntry(state, key, method, url.pathname, body);
      const lost = `${method} ${url.pathname}`;
      const times = state.lostResponses.get(lost) ?? 0;
      if (times > 0) {
        state.lostResponses.set(lost, times - 1);
        throw new TypeError("fetch failed: socket hang up");
      }
      return response;
    }
    const q = url.searchParams;
    if (opts.pageSize) q.set("limit", String(Math.min(opts.pageSize, Number(q.get("limit")))));
    const path = url.pathname;
    // Como la instancia real (sondas S1-T y S1-H): el proyecto incluye a sus hijos salvo con la
    // sintaxis de filtros; `subproject_id` y `status_id` sueltos se ignoran.
    const scope = (id: number): Set<number> =>
      !state.ignoreFilters &&
      q.get("set_filter") === "1" &&
      q.getAll("f[]").includes("subproject_id") &&
      q.get("op[subproject_id]") === "!*"
        ? new Set([id])
        : new Set([id, ...(state.children.get(id) ?? [])]);
    if (path === "/users/current.json") return json({ user: state.users.get(key) });
    if (path === "/projects.json") return paged("projects", state.projects.get(key) ?? [], q);
    if (path === "/issue_statuses.json") return json(fixture("issue_statuses.json"));
    const visible = new Set((state.projects.get(key) ?? []).map((p) => p.id as number));
    const members = /^\/projects\/(\d+)\/memberships\.json$/.exec(path);
    if (members) {
      const id = Number(members[1]);
      if (!visible.has(id)) return new Response("", { status: 403 });
      return paged("memberships", state.memberships.get(id) ?? [], q);
    }
    if (path === "/issues.json") {
      const id = Number(q.get("project_id"));
      if (!visible.has(id)) return new Response("", { status: 403 });
      const inScope = scope(id);
      const list = [...state.issues.values()].filter(
        (i) => inScope.has(i.project.id) && !state.hiddenIssues.get(key)?.has(i.id),
      );
      return paged("issues", list, q);
    }
    const one = /^\/issues\/(\d+)\.json$/.exec(path);
    if (one) {
      const id = Number(one[1]);
      if (state.hiddenIssues.get(key)?.has(id)) return new Response("", { status: 403 });
      const issue = state.issues.get(id);
      return issue ? json({ issue }) : new Response("", { status: 404 });
    }
    if (path === "/time_entries.json") {
      // Como la instancia real: solo respeta la sintaxis de filtros (`f[]`); `from`/`to` y
      // `user_id` sueltos se ignoran (D148).
      const filters = q.getAll("f[]");
      const dated =
        !state.ignoreFilters && q.get("set_filter") === "1" && filters.includes("spent_on");
      const [from, to] =
        dated && q.get("op[spent_on]") === "><"
          ? q.getAll("v[spent_on][]")
          : ["0000-00-00", "9999-99-99"];
      const inWindow = (e: Entry) =>
        (e.spent_on as string) >= (from ?? "") && (e.spent_on as string) <= (to ?? "");
      if (filters.includes("user_id") && q.get("v[user_id][]") === "me") {
        const me = state.users.get(key)?.id;
        const list = state.entries.filter(
          (e) => visible.has(e.project.id) && (e.user as { id: number }).id === me && inWindow(e),
        );
        return paged("time_entries", list, q);
      }
      const id = Number(q.get("project_id"));
      if (!visible.has(id) || state.noTimeAccess.get(key)?.has(id)) {
        return new Response("", { status: 403 });
      }
      const inScope = scope(id);
      const list = state.entries.filter(
        (e) => inScope.has(e.project.id) && inWindow(e) && !state.hiddenEntries.get(key)?.has(e.id),
      );
      return paged("time_entries", list, q);
    }
    return new Response("", { status: 404 });
  };
