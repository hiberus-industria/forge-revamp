// Cliente de GitHub con la App de la organización (D17, D28): JWT de la App (RS256) → token de la
// instalación de la organización (dura 1 h; se renueva 5 min antes) → API REST y GraphQL. Los
// listados se recorren enteros y en serie. Sin reintentos propios, salvo uno si GitHub rechaza la
// instalación guardada (App reinstalada): un límite de la API o un fallo corta la pasada y la
// reintenta pg-boss (D138); los webhooks perdidos los cubre la sincronización.
import { createPrivateKey, type KeyObject } from "node:crypto";
import { SignJWT } from "jose";
import { z } from "zod";
import type {
  CodeHost,
  CodeHostError,
  IssueFilter,
  UpstreamChangeRequest,
  UpstreamCheck,
  UpstreamIssue,
  UpstreamRepository,
} from "../../modules/catalog/index.ts";
import type { PullRequestComments } from "../../modules/reporting/index.ts";
import {
  type AsyncResult,
  err,
  fromPromise,
  fromThrowable,
  ok,
} from "../../shared/kernel/index.ts";
import { EXTERNAL_CALL_TIMEOUT_MS } from "../http/fetch-text.ts";
import {
  findMarkedComment,
  ISSUE_FIELDS,
  ownerAndName,
  PULL_REQUEST_FIELDS,
  translateChangeRequest,
  translateChangeRequestPage,
  translateCheckSuites,
  translateCreatedComment,
  translateInstallationRepositories,
  translateIssue,
  translateIssueNodeId,
  translateIssuePage,
  translateRepository,
  translateWorkflowRunAttempt,
  translateWorkflowRuns,
} from "./translator.ts";

const API = "https://api.github.com";
/** Issues por página: cada una trae listas anidadas (ramas, etiquetas, Projects, reaperturas). */
const ISSUES_PAGE = 50;
const REPOS_PAGE = 100;
/** PRs por página: cada una trae sus revisiones e issues de cierre. */
const PULLS_PAGE = 25;
/** CI y comentarios por página (REST). */
const REST_PAGE = 100;
/** Tope de páginas por listado: 50 000 issues. */
const MAX_PAGES = 1000;
const TOKEN_MARGIN_MS = 5 * 60 * 1000;

export interface GithubAppConfig {
  readonly appId: string;
  /** PEM (PKCS#1 o PKCS#8), tal cual o en base64. */
  readonly privateKey: string;
  /** Organización donde está instalada la App. */
  readonly org: string;
}

export interface GithubOptions extends GithubAppConfig {
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly now?: () => Date;
}

const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const unavailable = (reason: string): CodeHostError => ({ kind: "unavailable", reason });

/**
 * La clave privada de la App como `KeyObject`. Acepta el PEM tal cual, con los saltos de línea
 * escritos como `\n` (una línea en el `.env`) o en base64.
 */
export const parsePrivateKey = (value: string): KeyObject | null => {
  const text = value.includes("-----BEGIN")
    ? value.replace(/\\n/g, "\n")
    : Buffer.from(value, "base64").toString("utf8");
  const key = fromThrowable(
    () => createPrivateKey(text),
    () => "invalid" as const,
  );
  return key.ok ? key.value : null;
};

const tokenResponse = z.object({ token: z.string().min(1), expires_at: z.iso.datetime() });
const installationResponse = z.object({
  id: z.number().int().positive(),
  created_at: z.iso.datetime({ offset: true }),
});
const graphqlResponse = z.object({
  data: z.unknown().optional(),
  errors: z.array(z.object({ type: z.string().optional(), message: z.string() })).optional(),
});

type Http =
  | { readonly kind: "ok"; readonly body: unknown }
  | { readonly kind: "status"; readonly status: number };

/** La App de la organización: lectura (catalog) y el comentario de coste de las PRs (reporting). */
export interface GithubApp {
  readonly codeHost: CodeHost;
  readonly comments: PullRequestComments;
}

export const githubCodeHost = (opts: GithubOptions): CodeHost | null =>
  githubApp(opts)?.codeHost ?? null;

export const githubApp = (opts: GithubOptions): GithubApp | null => {
  const key = parsePrivateKey(opts.privateKey);
  if (!key) return null;
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? (() => new Date());
  let cached: { token: string; expiresAt: number } | null = null;
  let installation: { id: number; createdAt: Date } | null = null;

  const request = async (
    method: "GET" | "POST" | "PATCH",
    path: string,
    auth: string,
    body?: unknown,
  ): AsyncResult<Http, CodeHostError> => {
    const res = await fromPromise(
      doFetch(`${API}${path}`, {
        method,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: auth,
          "User-Agent": "forge-server",
          "X-GitHub-Api-Version": "2022-11-28",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "follow",
        signal: AbortSignal.timeout(opts.timeoutMs ?? EXTERNAL_CALL_TIMEOUT_MS),
      }),
      (e) => unavailable(reasonOf(e)),
    );
    if (!res.ok) return res;
    const response = res.value;
    if (!response.ok) {
      await response.body?.cancel();
      const status = response.status;
      // Límite de la API: el job falla y pg-boss reintenta más tarde. Un 401 no lo es, aunque traiga
      // agotado el cupo de las llamadas sin autenticar.
      const exhausted = response.headers.get("x-ratelimit-remaining") === "0" && status !== 401;
      if (exhausted || status === 429) {
        return err(unavailable(`límite de la API de GitHub (HTTP ${status})`));
      }
      return ok({ kind: "status", status });
    }
    const json = await fromPromise(response.json() as Promise<unknown>, (e) =>
      unavailable(`JSON: ${reasonOf(e)}`),
    );
    return json.ok ? ok({ kind: "ok", body: json.value }) : json;
  };

  const appJwt = async (): Promise<string> => {
    const iat = Math.floor(now().getTime() / 1000) - 60;
    return new SignJWT({})
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(opts.appId)
      .setIssuedAt(iat)
      .setExpirationTime(iat + 9 * 60)
      .sign(key);
  };

  const installationOf = async (
    jwt?: string,
  ): AsyncResult<{ id: number; createdAt: Date }, CodeHostError> => {
    if (installation) return ok(installation);
    const auth = jwt ?? `Bearer ${await appJwt()}`;
    const found = await request("GET", `/orgs/${encodeURIComponent(opts.org)}/installation`, auth);
    if (!found.ok) return found;
    if (found.value.kind !== "ok") {
      return err(unavailable(`instalación de la App en ${opts.org}: HTTP ${found.value.status}`));
    }
    const parsed = installationResponse.safeParse(found.value.body);
    if (!parsed.success) return err(unavailable("instalación de la App: respuesta inesperada"));
    installation = { id: parsed.data.id, createdAt: new Date(parsed.data.created_at) };
    return ok(installation);
  };

  /** Al reinstalar la App, la instalación guardada y su token dejan de valer. */
  const forgetInstallation = (): void => {
    installation = null;
    cached = null;
  };

  const token = async (): AsyncResult<string, CodeHostError> => {
    if (cached && cached.expiresAt - TOKEN_MARGIN_MS > now().getTime()) return ok(cached.token);
    const jwt = `Bearer ${await appJwt()}`;
    const issue = async (): AsyncResult<Http, CodeHostError> => {
      const found = await installationOf(jwt);
      if (!found.ok) return found;
      return request("POST", `/app/installations/${found.value.id}/access_tokens`, jwt);
    };
    const remembered = installation !== null;
    let issued = await issue();
    if (!issued.ok) return issued;
    const first = issued.value;
    if (remembered && first.kind === "status" && (first.status === 401 || first.status === 404)) {
      forgetInstallation();
      issued = await issue();
      if (!issued.ok) return issued;
    }
    if (issued.value.kind !== "ok") {
      return err(unavailable(`token de la instalación: HTTP ${issued.value.status}`));
    }
    const parsed = tokenResponse.safeParse(issued.value.body);
    if (!parsed.success) return err(unavailable("token de la instalación: respuesta inesperada"));
    cached = { token: parsed.data.token, expiresAt: Date.parse(parsed.data.expires_at) };
    return ok(cached.token);
  };

  /** Llamada con el token de la instalación; ante un 401, se busca de nuevo y se repite una vez. */
  const rest = async (
    path: string,
    method: "GET" | "POST" | "PATCH" = "GET",
    body?: unknown,
  ): AsyncResult<Http, CodeHostError> => {
    const t = await token();
    if (!t.ok) return t;
    const res = await request(method, path, `token ${t.value}`, body);
    if (!res.ok || res.value.kind === "ok" || res.value.status !== 401) return res;
    forgetInstallation();
    const renewed = await token();
    if (!renewed.ok) return renewed;
    return request(method, path, `token ${renewed.value}`, body);
  };

  /**
   * `null` en `data` = el recurso no existe o la App no lo ve (`NOT_FOUND`). Cualquier otro error
   * corta: un `FORBIDDEN` parcial (p. ej. sin permiso de Projects) dejaría el campo «Redmine» vacío
   * y desenlazaría issues.
   */
  const graphql = async (
    query: string,
    variables: Record<string, unknown>,
  ): AsyncResult<unknown, CodeHostError> => {
    const res = await rest("/graphql", "POST", { query, variables });
    if (!res.ok) return res;
    if (res.value.kind !== "ok") return err(unavailable(`GraphQL: HTTP ${res.value.status}`));
    const parsed = graphqlResponse.safeParse(res.value.body);
    if (!parsed.success) return err(unavailable("GraphQL: respuesta inesperada"));
    const fatal = (parsed.data.errors ?? []).filter((e) => e.type !== "NOT_FOUND");
    if (fatal.length > 0) {
      const first = fatal[0];
      return err(unavailable(`GraphQL: ${first?.type ?? "error"} ${first?.message ?? ""}`.trim()));
    }
    return ok(parsed.data.data ?? null);
  };

  const repoOf = (canonical: string) => {
    const parts = ownerAndName(canonical);
    return parts
      ? ok(parts)
      : err(unavailable(`repositorio sin forma github.com/org/repo: ${canonical}`));
  };

  const pullsQuery = `${PULL_REQUEST_FIELDS}
query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: ${PULLS_PAGE}, after: $after, orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes { ...PullRequestFields }
    }
  }
}`;

  /** `/repos/org/repo` del canónico. */
  const repoPath = (canonical: string) => {
    const repo = repoOf(canonical);
    return repo.ok
      ? ok(`/repos/${encodeURIComponent(repo.value.owner)}/${encodeURIComponent(repo.value.name)}`)
      : repo;
  };

  const issueByNodeId: CodeHost["issueByNodeId"] = async (nodeId) => {
    const data = await graphql(
      `${ISSUE_FIELDS}
query($id: ID!) { node(id: $id) { __typename ...IssueFields } }`,
      { id: nodeId },
    );
    if (!data.ok) return data;
    const node = z
      .object({ node: z.object({ __typename: z.string() }).loose().nullable() })
      .nullable()
      .safeParse(data.value);
    if (!node.success) return err(unavailable("node: respuesta inesperada"));
    const raw = node.data?.node;
    if (raw?.__typename !== "Issue") return ok(null);
    const issue = translateIssue(raw);
    return issue.ok ? ok(issue.value) : err(unavailable(issue.error.reason));
  };

  /** Listado REST paginado; 404 = no hay nada (repo sin Actions, SHA desconocido). */
  const pages = async <T>(
    path: string,
    what: string,
    parse: (
      body: unknown,
    ) =>
      | { ok: true; value: { total: number; items: T[] } }
      | { ok: false; error: { reason: string } },
  ): AsyncResult<T[], CodeHostError> => {
    const out: T[] = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const sep = path.includes("?") ? "&" : "?";
      const res = await rest(`${path}${sep}per_page=${REST_PAGE}&page=${page}`);
      if (!res.ok) return res;
      if (res.value.kind !== "ok") {
        if (res.value.status === 404) return ok(out);
        return err(unavailable(`${what}: HTTP ${res.value.status}`));
      }
      const parsed = parse(res.value.body);
      if (!parsed.ok) return err(unavailable(parsed.error.reason));
      out.push(...parsed.value.items);
      // `items` ya va filtrado: el final lo dice el total del listado.
      if (page * REST_PAGE >= parsed.value.total) return ok(out);
    }
    return err(unavailable(`${what}: demasiadas páginas`));
  };

  const codeHost: CodeHost = {
    async repositories() {
      const out: UpstreamRepository[] = [];
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const res = await rest(`/installation/repositories?per_page=${REPOS_PAGE}&page=${page}`);
        if (!res.ok) return res;
        if (res.value.kind !== "ok") {
          return err(unavailable(`repositorios de la instalación: HTTP ${res.value.status}`));
        }
        const parsed = translateInstallationRepositories(res.value.body);
        if (!parsed.ok) return err(unavailable(parsed.error.reason));
        out.push(...parsed.value.repositories);
        if (parsed.value.repositories.length === 0 || out.length >= parsed.value.total)
          return ok(out);
      }
      return err(unavailable("repositorios de la instalación: demasiadas páginas"));
    },

    async repository(externalId) {
      const res = await rest(`/repositories/${externalId}`);
      if (!res.ok) return res;
      if (res.value.kind !== "ok") {
        return res.value.status === 404 || res.value.status === 403
          ? ok(null)
          : err(unavailable(`repositorio ${externalId}: HTTP ${res.value.status}`));
      }
      const parsed = translateRepository(res.value.body);
      return parsed.ok ? ok(parsed.value) : err(unavailable(parsed.error.reason));
    },

    async issues(canonical, filter: IssueFilter) {
      const repo = repoOf(canonical);
      if (!repo.ok) return repo;
      const query = `${ISSUE_FIELDS}
query($owner: String!, $name: String!, $after: String, $since: DateTime, $states: [IssueState!]) {
  repository(owner: $owner, name: $name) {
    issues(first: ${ISSUES_PAGE}, after: $after, states: $states, filterBy: { since: $since },
           orderBy: { field: UPDATED_AT, direction: ASC }) {
      pageInfo { hasNextPage endCursor }
      nodes { ...IssueFields }
    }
  }
}`;
      const out: UpstreamIssue[] = [];
      let after: string | null = null;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const data = await graphql(query, {
          ...repo.value,
          after,
          since: "since" in filter && filter.since ? filter.since.toISOString() : null,
          states: "state" in filter ? ["OPEN"] : null,
        });
        if (!data.ok) return data;
        const parsed = translateIssuePage(data.value);
        if (!parsed.ok) return err(unavailable(parsed.error.reason));
        if (parsed.value.issues === null) return ok(null);
        out.push(...parsed.value.issues);
        if (parsed.value.next === null) return ok(out);
        after = parsed.value.next;
      }
      return err(unavailable(`issues de ${canonical}: demasiadas páginas`));
    },

    async issue(canonical, number) {
      const repo = repoOf(canonical);
      if (!repo.ok) return repo;
      const data = await graphql(
        `${ISSUE_FIELDS}
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { issue(number: $number) { ...IssueFields } }
}`,
        { ...repo.value, number },
      );
      if (!data.ok) return data;
      const node = z
        .object({ repository: z.object({ issue: z.unknown() }).nullable() })
        .nullable()
        .safeParse(data.value);
      if (!node.success) return err(unavailable("issue: respuesta inesperada"));
      if (!node.data?.repository) return ok({ kind: "hidden" });
      const raw = node.data.repository.issue;
      if (raw != null) {
        const issue = translateIssue(raw);
        return issue.ok
          ? ok({ kind: "found", issue: issue.value })
          : err(unavailable(issue.error.reason));
      }
      // GraphQL dice lo mismo de una borrada que de una transferida; REST redirige (301) al destino.
      const base = repoPath(canonical);
      if (!base.ok) return base;
      const res = await rest(`${base.value}/issues/${number}`);
      if (!res.ok) return res;
      if (res.value.kind !== "ok") {
        return res.value.status === 404 || res.value.status === 410
          ? ok({ kind: "gone" })
          : err(unavailable(`issue ${canonical}#${number}: HTTP ${res.value.status}`));
      }
      const nodeId = translateIssueNodeId(res.value.body);
      if (!nodeId.ok) return err(unavailable(nodeId.error.reason));
      const moved = await issueByNodeId(nodeId.value);
      if (!moved.ok) return moved;
      return ok(moved.value ? { kind: "found", issue: moved.value } : { kind: "gone" });
    },

    issueByNodeId,

    async installedAt() {
      const found = await installationOf();
      return found.ok ? ok(found.value.createdAt) : found;
    },

    async changeRequests(canonical, since) {
      const repo = repoOf(canonical);
      if (!repo.ok) return repo;
      const out: UpstreamChangeRequest[] = [];
      let after: string | null = null;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const data = await graphql(pullsQuery, { ...repo.value, after });
        if (!data.ok) return data;
        const parsed = translateChangeRequestPage(data.value);
        if (!parsed.ok) return err(unavailable(parsed.error.reason));
        if (parsed.value.changeRequests === null) return ok(out);
        // De la más reciente a la más antigua: al pasar de `since` ya no queda nada nuevo.
        for (const cr of parsed.value.changeRequests) {
          if (cr.updatedAt < since) return ok(out);
          out.push(cr);
        }
        if (parsed.value.next === null) return ok(out);
        after = parsed.value.next;
      }
      return err(unavailable(`PRs de ${canonical}: demasiadas páginas`));
    },

    async changeRequest(canonical, number) {
      const repo = repoOf(canonical);
      if (!repo.ok) return repo;
      const data = await graphql(
        `${PULL_REQUEST_FIELDS}
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ...PullRequestFields } }
}`,
        { ...repo.value, number },
      );
      if (!data.ok) return data;
      const node = z
        .object({ repository: z.object({ pullRequest: z.unknown() }).nullable() })
        .nullable()
        .safeParse(data.value);
      if (!node.success) return err(unavailable("pull request: respuesta inesperada"));
      const raw = node.data?.repository?.pullRequest;
      if (raw == null) return ok(null);
      const cr = translateChangeRequest(raw);
      return cr.ok ? ok(cr.value) : err(unavailable(cr.error.reason));
    },

    async checks(canonical, headSha) {
      const base = repoPath(canonical);
      if (!base.ok) return base;
      const sha = encodeURIComponent(headSha);
      const suites = await pages<UpstreamCheck>(
        `${base.value}/commits/${sha}/check-suites`,
        "check suites",
        (body) => {
          const r = translateCheckSuites(body);
          return r.ok ? ok({ total: r.value.total, items: r.value.checks }) : r;
        },
      );
      if (!suites.ok) return suites;
      const retried: { externalId: string; attempts: number }[] = [];
      const runs = await pages<UpstreamCheck>(
        `${base.value}/actions/runs?head_sha=${sha}`,
        "workflow runs",
        (body) => {
          const r = translateWorkflowRuns(body);
          if (!r.ok) return r;
          retried.push(...r.value.retried);
          return ok({ total: r.value.total, items: r.value.runs });
        },
      );
      if (!runs.ok) return runs;
      // El listado solo da el último intento: los anteriores (un rojo antes de relanzar) aparte.
      const earlier: UpstreamCheck[] = [];
      for (const run of retried) {
        for (let attempt = 1; attempt < run.attempts; attempt += 1) {
          const res = await rest(
            `${base.value}/actions/runs/${run.externalId}/attempts/${attempt}`,
          );
          if (!res.ok) return res;
          if (res.value.kind !== "ok") {
            if (res.value.status === 404) continue;
            return err(unavailable(`intento de workflow run: HTTP ${res.value.status}`));
          }
          const parsed = translateWorkflowRunAttempt(res.value.body);
          if (!parsed.ok) return err(unavailable(parsed.error.reason));
          if (parsed.value) earlier.push(parsed.value);
        }
      }
      return ok([...suites.value, ...runs.value, ...earlier]);
    },
  };

  const comments: PullRequestComments = {
    async find(canonical, number, marker) {
      const base = repoPath(canonical);
      if (!base.ok) return base;
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const res = await rest(
          `${base.value}/issues/${number}/comments?per_page=${REST_PAGE}&page=${page}`,
        );
        if (!res.ok) return res;
        if (res.value.kind !== "ok") {
          return err(unavailable(`comentarios de la PR: HTTP ${res.value.status}`));
        }
        const parsed = findMarkedComment(res.value.body, marker);
        if (!parsed.ok) return err(unavailable(parsed.error.reason));
        if (parsed.value.found !== null) return ok(parsed.value.found);
        if (parsed.value.count < REST_PAGE) return ok(null);
      }
      return err(unavailable("comentarios de la PR: demasiadas páginas"));
    },

    async create(canonical, number, body) {
      const base = repoPath(canonical);
      if (!base.ok) return base;
      const res = await rest(`${base.value}/issues/${number}/comments`, "POST", { body });
      if (!res.ok) return res;
      if (res.value.kind !== "ok") {
        return err(unavailable(`publicar el comentario: HTTP ${res.value.status}`));
      }
      const id = translateCreatedComment(res.value.body);
      return id.ok ? ok(id.value) : err(unavailable(id.error.reason));
    },

    async update(canonical, commentId, body) {
      const base = repoPath(canonical);
      if (!base.ok) return base;
      const res = await rest(
        `${base.value}/issues/comments/${encodeURIComponent(commentId)}`,
        "PATCH",
        { body },
      );
      if (!res.ok) return res;
      if (res.value.kind === "ok") return ok(true);
      if (res.value.status === 404) return ok(false);
      return err(unavailable(`editar el comentario: HTTP ${res.value.status}`));
    },
  };

  return { codeHost, comments };
};
