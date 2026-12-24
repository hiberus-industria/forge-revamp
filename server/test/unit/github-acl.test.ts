// ACL de GitHub (04 § ACL de GitHub) con fixtures anonimizados: issues por GraphQL (ramas
// vinculadas, campo «Redmine», reaperturas), repos por REST, avisos de webhook (D121), firma HMAC
// y el cliente con la App (token de la instalación, paginación, NOT_FOUND, límites).
import { createHmac, generateKeyPairSync } from "node:crypto";
import { decodeProtectedHeader, jwtVerify } from "jose";
import { describe, expect, it } from "vitest";
import {
  githubApp,
  githubCodeHost,
  parsePrivateKey,
} from "../../src/integrations/github/client.ts";
import {
  findMarkedComment,
  translateChangeRequestPage,
  translateCheckSuites,
  translateInstallationRepositories,
  translateIssuePage,
  translateRepository,
  translateWebhook,
  translateWorkflowRuns,
} from "../../src/integrations/github/translator.ts";
import { validSignature } from "../../src/integrations/github/webhook.ts";
import { readFixture } from "../support/pricing.ts";

const fixture = (name: string): unknown => JSON.parse(readFixture(`github/__fixtures__/${name}`));
const AT = new Date("2026-12-14T09:00:00Z");

describe("traductor: issues", () => {
  it("una página trae las issues con ramas, campo «Redmine», tipo, etiquetas y reaperturas", () => {
    const page = translateIssuePage(
      (fixture("graphql-issues-page-1.json") as { data: unknown }).data,
    );
    expect(page.ok).toBe(true);
    if (!page.ok) return;
    expect(page.value.next).toBe("Y3Vyc29yOnYyOpK0MjAyNi0xMi0xM1Qx");
    const [i56, i97] = page.value.issues ?? [];
    expect(i56).toEqual({
      repository: {
        externalId: 900001,
        canonical: "github.com/acme/picking",
        defaultBranch: "main",
      },
      number: 56,
      title: "Pantalla de login",
      state: "open",
      stateReason: null,
      closedAt: null,
      updatedAt: new Date("2026-12-13T10:00:00Z"),
      type: "Feature",
      labels: ["frontend", "auth"],
      // Una rama vinculada ya borrada (`ref: null`) no cuenta.
      linkedBranches: ["pantalla-login"],
      chargeCodeRefs: ["4521"],
      reopened: [{ externalId: "RE_kwDOAAAAAAAAAAAA1", at: new Date("2026-12-12T09:30:00Z") }],
    });
    expect(i97).toMatchObject({
      state: "closed",
      stateReason: "completed",
      closedAt: new Date("2026-12-13T23:02:38Z"),
      type: null,
      chargeCodeRefs: [],
      linkedBranches: [],
    });
  });

  it("última página: sin cursor; una issue en dos Projects trae los dos valores", () => {
    const page = translateIssuePage(
      (fixture("graphql-issues-page-2.json") as { data: unknown }).data,
    );
    expect(page.ok && page.value.next).toBeNull();
    if (!page.ok) return;
    expect(page.value.issues?.[0]).toMatchObject({
      stateReason: "not_planned",
      chargeCodeRefs: ["4521", "4600"],
    });
  });

  it("un repo que no existe da `null`; un nodo sin la forma esperada es un error", () => {
    expect(translateIssuePage({ repository: null })).toEqual({
      ok: true,
      value: { issues: null, next: null },
    });
    const bad = translateIssuePage({
      repository: {
        issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ number: "x" }] },
      },
    });
    expect(bad.ok).toBe(false);
  });
});

describe("traductor: repositorios", () => {
  it("repos de la instalación y un repo por id, con `github.com/` delante", () => {
    const list = translateInstallationRepositories(fixture("rest-installation-repositories.json"));
    expect(list).toEqual({
      ok: true,
      value: {
        total: 2,
        repositories: [
          {
            externalId: 900001,
            canonical: "github.com/acme/picking",
            defaultBranch: "main",
            visibility: "private",
          },
          {
            externalId: 900002,
            canonical: "github.com/acme/osiris",
            defaultBranch: "develop",
            visibility: "private",
          },
        ],
      },
    });
    expect(translateRepository(fixture("rest-repository.json"))).toEqual({
      ok: true,
      value: {
        externalId: 900001,
        canonical: "github.com/acme/picking-app",
        defaultBranch: "main",
        visibility: "private",
      },
    });
  });
});

describe("traductor: webhooks (D121)", () => {
  const picking = {
    externalId: 900001,
    canonical: "github.com/acme/picking",
    defaultBranch: "main",
    visibility: "private",
  };
  const signal = (event: string, name: string) => translateWebhook(event, fixture(name), AT);

  it("issues: relee la issue; deleted y transferred llevan su caso", () => {
    expect(signal("issues", "webhook-issues-opened.json")).toEqual({
      ok: true,
      value: { kind: "issue", repository: picking, number: 56 },
    });
    expect(signal("issues", "webhook-issues-deleted.json")).toEqual({
      ok: true,
      value: { kind: "issue_deleted", repository: picking, number: 97 },
    });
    expect(signal("issues", "webhook-issues-transferred.json")).toEqual({
      ok: true,
      value: {
        kind: "issue_transferred",
        repository: picking,
        number: 56,
        to: {
          repository: {
            externalId: 900002,
            canonical: "github.com/acme/osiris",
            defaultBranch: "develop",
            visibility: "private",
          },
          number: 12,
        },
      },
    });
  });

  it("create: solo ramas, con la hora de llegada como creación (D122)", () => {
    expect(signal("create", "webhook-create-branch.json")).toEqual({
      ok: true,
      value: {
        kind: "branch_created",
        repository: picking,
        branch: "pantalla-login",
        at: AT.toISOString(),
      },
    });
    expect(signal("create", "webhook-create-tag.json")).toEqual({ ok: true, value: null });
  });

  it("repository y projects_v2_item: qué releer; un borrador no es una issue", () => {
    expect(signal("repository", "webhook-repository-renamed.json")).toEqual({
      ok: true,
      value: { kind: "repository", externalId: 900001 },
    });
    expect(signal("projects_v2_item", "webhook-projects-v2-item-edited.json")).toEqual({
      ok: true,
      value: { kind: "project_item", nodeId: "I_kwDOAAAAAc4AAAAB" },
    });
    expect(signal("projects_v2_item", "webhook-projects-v2-item-draft.json")).toEqual({
      ok: true,
      value: null,
    });
  });

  it("eventos de otros paquetes se ignoran; un payload sin forma es un error", () => {
    expect(translateWebhook("star", {}, AT)).toEqual({ ok: true, value: null });
    expect(translateWebhook("pull_request", {}, AT).ok).toBe(false);
    expect(translateWebhook("ping", { zen: "x" }, AT)).toEqual({ ok: true, value: null });
    expect(translateWebhook("issues", { action: "opened" }, AT).ok).toBe(false);
  });
});

describe("firma HMAC del webhook", () => {
  const secret = "s3cret-s3cret-s3cret";
  const body = '{"zen":"Keep it logically awesome."}';
  const sign = (b: string, s = secret) =>
    `sha256=${createHmac("sha256", s).update(b).digest("hex")}`;

  it("vale la firma del cuerpo exacto con el secreto", () => {
    expect(validSignature(secret, body, sign(body))).toBe(true);
  });

  it("no vale otro cuerpo, otro secreto, sin prefijo o sin cabecera", () => {
    expect(validSignature(secret, `${body} `, sign(body))).toBe(false);
    expect(validSignature(secret, body, sign(body, "otro-secreto-otro-secreto"))).toBe(false);
    expect(validSignature(secret, body, sign(body).slice("sha256=".length))).toBe(false);
    expect(validSignature(secret, body, "sha256=abc")).toBe(false);
    expect(validSignature(secret, body, null)).toBe(false);
  });
});

// ── Cliente con un GitHub falso ──────────────────────────────────────────────────────────────

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
/** Las claves de las GitHub Apps se descargan en PKCS#1. */
const PEM = privateKey.export({ type: "pkcs1", format: "pem" }).toString();

interface Call {
  readonly method: string;
  readonly path: string;
  readonly auth: string | null;
  readonly body: { query?: string; variables?: Record<string, unknown> } | null;
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

const fakeGithub = (
  graphql: (call: Call) => Response,
  rest: (call: Call) => Response | null = () => null,
) => {
  const calls: Call[] = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const call: Call = {
      method: init?.method ?? "GET",
      path: `${url.pathname}${url.search}`,
      auth: new Headers(init?.headers).get("authorization"),
      body: init?.body ? (JSON.parse(String(init.body)) as Call["body"]) : null,
    };
    calls.push(call);
    if (call.path === "/orgs/acme/installation") {
      return json({ id: 600001, created_at: "2026-12-01T09:00:00Z" });
    }
    if (call.path === "/app/installations/600001/access_tokens") {
      return json({ token: "ghs_test", expires_at: "2026-12-14T10:00:00Z" }, 201);
    }
    if (call.path === "/graphql") return graphql(call);
    return rest(call) ?? json({ message: "Not Found" }, 404);
  }) as typeof globalThis.fetch;
  return { calls, fetch: fakeFetch };
};

const host = (fake: ReturnType<typeof fakeGithub>) => {
  const h = githubCodeHost({
    appId: "123456",
    privateKey: PEM,
    org: "acme",
    fetch: fake.fetch,
    now: () => AT,
  });
  if (!h) throw new Error("clave no válida");
  return h;
};

describe("cliente", () => {
  it("la clave se acepta en PEM, con \\n escritos o en base64; otra cosa no", () => {
    expect(parsePrivateKey(PEM)).not.toBeNull();
    expect(parsePrivateKey(PEM.replace(/\n/g, "\\n"))).not.toBeNull();
    expect(parsePrivateKey(Buffer.from(PEM).toString("base64"))).not.toBeNull();
    expect(parsePrivateKey("no es una clave")).toBeNull();
  });

  it("firma el JWT de la App, saca el token de la instalación y lo reutiliza", async () => {
    const fake = fakeGithub(() => json({ data: { repository: null } }));
    const h = host(fake);
    await h.issue("github.com/acme/picking", 1);
    await h.issue("github.com/acme/picking", 2);
    const [installation, token, ...rest] = fake.calls;
    expect(installation?.auth?.startsWith("Bearer ")).toBe(true);
    const jwt = installation?.auth?.slice("Bearer ".length) ?? "";
    expect(decodeProtectedHeader(jwt).alg).toBe("RS256");
    const verified = await jwtVerify(jwt, publicKey, { currentDate: AT });
    expect(verified.payload).toMatchObject({ iss: "123456" });
    expect(token?.method).toBe("POST");
    expect(rest.map((c) => [c.path, c.auth])).toEqual([
      ["/graphql", "token ghs_test"],
      ["/graphql", "token ghs_test"],
    ]);
  });

  it("recorre todas las páginas de issues con el cursor y el filtro pedido", async () => {
    const pages = [fixture("graphql-issues-page-1.json"), fixture("graphql-issues-page-2.json")];
    const fake = fakeGithub(() => json(pages.shift()));
    const since = new Date("2026-12-01T00:00:00Z");
    const issues = await host(fake).issues("github.com/acme/picking", { since });
    expect(issues.ok && issues.value?.map((i) => i.number)).toEqual([56, 97, 63]);
    const vars = fake.calls.filter((c) => c.path === "/graphql").map((c) => c.body?.variables);
    expect(vars).toEqual([
      { owner: "acme", name: "picking", after: null, since: since.toISOString(), states: null },
      {
        owner: "acme",
        name: "picking",
        after: "Y3Vyc29yOnYyOpK0MjAyNi0xMi0xM1Qx",
        since: since.toISOString(),
        states: null,
      },
    ]);
    const open = fakeGithub(() => json(fixture("graphql-issues-page-2.json")));
    await host(open).issues("github.com/acme/picking", { state: "open" });
    expect(open.calls.find((c) => c.path === "/graphql")?.body?.variables).toMatchObject({
      since: null,
      states: ["OPEN"],
    });
  });

  it("un repo sin issues abiertas da la lista vacía; uno que la App no ve, `null`", async () => {
    const empty = { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } };
    const read = (repository: unknown) =>
      host(fakeGithub(() => json({ data: { repository } }))).issues("github.com/acme/picking", {
        state: "open",
      });
    expect(await read(empty)).toEqual({ ok: true, value: [] });
    expect(await read(null)).toEqual({ ok: true, value: null });
  });

  // Comprobado con la API real el 2026-12-24 (repos públicos): por el número de antes de una issue
  // transferida, GraphQL responde `NOT_FOUND`, igual que con una que no existe, y REST un 301 a
  // `/repos/{org}/{repo nuevo}/issues/{n}`, que `fetch` sigue. Una borrada da 404 o 410 en REST
  // (el 410, según la documentación de GitHub; no se ha visto).
  it("issue transferida: GraphQL no la da por su número de antes y REST lleva a la de ahora", async () => {
    const page = fixture("graphql-issues-page-1.json") as {
      data: { repository: { issues: { nodes: Record<string, unknown>[] } } };
    };
    const node = {
      __typename: "Issue",
      ...page.data.repository.issues.nodes[0],
      number: 12,
      repository: { databaseId: 900002, nameWithOwner: "acme/osiris" },
    };
    const fake = fakeGithub(
      (call) =>
        call.body?.variables?.id === "I_moved"
          ? json({ data: { node } })
          : json(fixture("graphql-issue-not-found.json")),
      (call) =>
        call.path === "/repos/acme/picking/issues/56"
          ? json({ node_id: "I_moved", number: 12 })
          : null,
    );
    expect(await host(fake).issue("github.com/acme/picking", 56)).toMatchObject({
      ok: true,
      value: {
        kind: "found",
        issue: { number: 12, repository: { canonical: "github.com/acme/osiris" } },
      },
    });
  });

  it("issue que no existe: `gone` con 404 o 410; `hidden` si no se ve el repo; otro fallo corta", async () => {
    const lookup = (status: number) =>
      host(
        fakeGithub(
          () => json(fixture("graphql-issue-not-found.json")),
          () => json({}, status),
        ),
      ).issue("github.com/acme/picking", 999);
    expect(await lookup(404)).toEqual({ ok: true, value: { kind: "gone" } });
    expect(await lookup(410)).toEqual({ ok: true, value: { kind: "gone" } });
    expect((await lookup(403)).ok).toBe(false);
    expect((await lookup(502)).ok).toBe(false);
    const hidden = await host(
      fakeGithub(() =>
        json({ data: { repository: null }, errors: [{ type: "NOT_FOUND", message: "x" }] }),
      ),
    ).issue("github.com/acme/picking", 56);
    expect(hidden).toEqual({ ok: true, value: { kind: "hidden" } });
  });

  it("FORBIDDEN (p. ej. sin permiso de Projects) corta", async () => {
    const forbidden = await host(fakeGithub(() => json(fixture("graphql-forbidden.json")))).issue(
      "github.com/acme/picking",
      56,
    );
    expect(forbidden.ok).toBe(false);
  });

  it("issue por id global: solo si el nodo es una issue", async () => {
    const node = (
      fixture("graphql-issues-page-1.json") as {
        data: { repository: { issues: { nodes: unknown[] } } };
      }
    ).data.repository.issues.nodes[0] as Record<string, unknown>;
    const found = await host(
      fakeGithub(() => json({ data: { node: { __typename: "Issue", ...node } } })),
    ).issueByNodeId("I_kwDOAAAAAc4AAAAB");
    expect(found.ok && found.value?.number).toBe(56);
    const draft = await host(
      fakeGithub(() => json({ data: { node: { __typename: "DraftIssue" } } })),
    ).issueByNodeId("DI_x");
    expect(draft).toEqual({ ok: true, value: null });
  });

  it("repos de la instalación paginados; un repo que ya no se ve es `null`", async () => {
    const fake = fakeGithub(
      () => json({}),
      (call) => {
        if (call.path.startsWith("/installation/repositories")) {
          return json(fixture("rest-installation-repositories.json"));
        }
        if (call.path === "/repositories/900001") return json(fixture("rest-repository.json"));
        return null;
      },
    );
    const h = host(fake);
    const repos = await h.repositories();
    expect(repos.ok && repos.value.map((r) => r.canonical)).toEqual([
      "github.com/acme/picking",
      "github.com/acme/osiris",
    ]);
    expect((await h.repository(900001)).ok).toBe(true);
    expect(await h.repository(900009)).toEqual({ ok: true, value: null });
  });

  it("el límite de la API y los 5xx son `unavailable` (reintenta pg-boss)", async () => {
    const limited = fakeGithub(() =>
      json({ message: "API rate limit exceeded" }, 403, { "x-ratelimit-remaining": "0" }),
    );
    const r = await host(limited).issue("github.com/acme/picking", 1);
    expect(r).toMatchObject({ ok: false, error: { kind: "unavailable" } });
    const down = await host(fakeGithub(() => json({}, 502))).issue("github.com/acme/picking", 1);
    expect(down.ok).toBe(false);
  });
});

describe("cliente: App reinstalada (D75)", () => {
  /** GitHub con la instalación `id` viva: las demás y sus tokens ya no valen. */
  const reinstallable = () => {
    const live = { id: 1, installedAt: "2026-12-01T09:00:00Z", rejectAll: false };
    let at = AT;
    const paths: string[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      paths.push(path);
      if (path === "/orgs/acme/installation") {
        return json({ id: live.id, created_at: live.installedAt });
      }
      const issued = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(path);
      if (issued) {
        if (Number(issued[1]) !== live.id) return json({ message: "Not Found" }, 404);
        const expires_at = new Date(at.getTime() + 60 * 60 * 1000).toISOString();
        return json({ token: `ghs_${live.id}`, expires_at }, 201);
      }
      const auth = new Headers(init?.headers).get("authorization");
      if (live.rejectAll || auth !== `token ghs_${live.id}`) {
        // Un token que ya no vale cuenta como sin autenticar, con su cupo por IP.
        return json({ message: "Bad credentials" }, 401, { "x-ratelimit-remaining": "0" });
      }
      return json({ data: { repository: null } });
    }) as typeof globalThis.fetch;
    const h = githubCodeHost({
      appId: "123456",
      privateKey: PEM,
      org: "acme",
      fetch,
      now: () => at,
    });
    if (!h) throw new Error("clave no válida");
    return {
      live,
      paths,
      read: () => h.issue("github.com/acme/picking", 1),
      installedAt: () => h.installedAt(),
      wait: (ms: number) => {
        at = new Date(at.getTime() + ms);
      },
      reinstall: () => {
        live.id = 2;
        live.installedAt = "2026-12-14T08:00:00Z";
      },
    };
  };

  it("con el token aún guardado, el 401 busca la instalación nueva y repite la llamada", async () => {
    const g = reinstallable();
    expect((await g.read()).ok).toBe(true);
    g.reinstall();
    expect((await g.read()).ok).toBe(true);
    expect(await g.installedAt()).toEqual({ ok: true, value: new Date("2026-12-14T08:00:00Z") });
  });

  it("con el token caducado, el 404 al pedir otro busca la instalación nueva", async () => {
    const g = reinstallable();
    await g.read();
    g.reinstall();
    g.wait(2 * 60 * 60 * 1000);
    expect((await g.read()).ok).toBe(true);
  });

  it("si GitHub lo sigue rechazando, repite una sola vez y falla", async () => {
    const g = reinstallable();
    g.live.rejectAll = true;
    expect(await g.read()).toMatchObject({ ok: false, error: { kind: "unavailable" } });
    expect(g.paths.filter((p) => p === "/graphql")).toHaveLength(2);
  });
});

// ── P3.1: PRs, CI y el comentario de coste ───────────────────────────────────────────────────

describe("traductor: PRs (D90, D175)", () => {
  const page = translateChangeRequestPage(
    (fixture("graphql-pull-requests-page.json") as { data: unknown }).data,
  );

  it("estado, etapas, tamaño, rama base e issues de cierre", () => {
    expect(page.ok).toBe(true);
    if (!page.ok) return;
    expect(page.value.next).toBe("Y3Vyc29yOnYyOpK0MjAyNi0xMi0xNVQwOTozOTo1NFo=");
    const [merged, draft] = page.value.changeRequests ?? [];
    expect(merged).toMatchObject({
      repository: {
        externalId: 900001,
        canonical: "github.com/acme/picking",
        visibility: "private",
      },
      number: 88,
      state: "merged",
      createdAt: new Date("2026-12-12T09:00:00Z"),
      readyAt: new Date("2026-12-12T15:00:00Z"),
      mergedAt: new Date("2026-12-15T11:14:33Z"),
      headBranch: "56-login",
      baseBranch: "main",
      additions: 2975,
      deletions: 345,
      changedFiles: 34,
      commits: 4,
      closingIssues: [{ repository: { externalId: 900001 }, number: 56 }],
    });
    expect(draft).toMatchObject({ number: 89, state: "draft", readyAt: null, closedAt: null });
  });

  it("revisiones: solo metadatos, sin las pendientes; el bot se marca (nunca el cuerpo)", () => {
    if (!page.ok) throw new Error("página");
    const reviews = page.value.changeRequests?.[0]?.reviews ?? [];
    expect(reviews).toEqual([
      {
        externalId: "PRR_1",
        state: "commented",
        byBot: false,
        commitSha: "a1",
        submittedAt: new Date("2026-12-13T10:00:00Z"),
      },
      {
        externalId: "PRR_2",
        state: "approved",
        byBot: false,
        commitSha: "a1",
        submittedAt: new Date("2026-12-13T11:00:00Z"),
      },
      {
        externalId: "PRR_3",
        state: "commented",
        byBot: true,
        commitSha: "a0",
        submittedAt: new Date("2026-12-13T09:00:00Z"),
      },
    ]);
    expect(JSON.stringify(page.value)).not.toContain("no debe guardarse");
  });
});

describe("traductor: CI (D90)", () => {
  it("check suites terminadas; ni las de Actions (van por sus runs) ni las de Copilot", () => {
    const r = translateCheckSuites(fixture("rest-check-suites.json"));
    expect(r.ok && r.value.checks).toEqual([
      {
        headSha: "4b89802",
        kind: "check_suite",
        externalId: "133877445126",
        name: "Vercel",
        conclusion: "failure",
        attempt: 1,
        completedAt: new Date("2026-12-15T11:10:23Z"),
      },
    ]);
  });

  it("workflow runs terminados con su intento; los `dynamic` de Copilot no cuentan", () => {
    const r = translateWorkflowRuns(fixture("rest-workflow-runs.json"));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.runs.map((c) => [c.name, c.conclusion, c.attempt])).toEqual([
      ["CI", "success", 2],
    ]);
    expect(r.value.retried).toEqual([{ externalId: "49540152867", attempts: 2 }]);
    expect(JSON.stringify(r.value)).not.toContain("no debe guardarse");
  });
});

describe("traductor: webhooks de PRs y CI", () => {
  const picking = {
    externalId: 900001,
    canonical: "github.com/acme/picking",
    defaultBranch: "main",
    visibility: "private",
  };
  const signal = (event: string, name: string) => translateWebhook(event, fixture(name), AT);

  it("pull_request y pull_request_review: se relee la PR", () => {
    const expected = {
      ok: true,
      value: { kind: "change_request", repository: picking, number: 88 },
    };
    expect(signal("pull_request", "webhook-pull-request-opened.json")).toEqual(expected);
    expect(signal("pull_request_review", "webhook-pull-request-review-submitted.json")).toEqual(
      expected,
    );
  });

  it("check_suite y workflow_run: solo al terminar, con el SHA y la rama de la head", () => {
    expect(signal("check_suite", "webhook-check-suite-completed.json")).toEqual({
      ok: true,
      value: { kind: "checks", repository: picking, headSha: "4b89802", headBranch: "56-login" },
    });
    expect(signal("workflow_run", "webhook-workflow-run-requested.json")).toEqual({
      ok: true,
      value: null,
    });
  });
});

describe("cliente: PRs, CI y comentarios", () => {
  const app = (fake: ReturnType<typeof fakeGithub>) => {
    const a = githubApp({
      appId: "123456",
      privateKey: PEM,
      org: "acme",
      fetch: fake.fetch,
      now: () => AT,
    });
    if (!a) throw new Error("clave no válida");
    return a;
  };

  it("la fecha de instalación sale de la instalación de la organización (D75)", async () => {
    const h = host(fakeGithub(() => json({})));
    expect(await h.installedAt()).toEqual({ ok: true, value: new Date("2026-12-01T09:00:00Z") });
  });

  it("lee PRs hasta la primera más antigua que `since`", async () => {
    const fake = fakeGithub(() => json(fixture("graphql-pull-requests-page.json")));
    const r = await host(fake).changeRequests(
      "github.com/acme/picking",
      new Date("2026-12-15T00:00:00Z"),
    );
    expect(r.ok && r.value.map((c) => c.number)).toEqual([88]);
    expect(fake.calls.filter((c) => c.path === "/graphql")).toHaveLength(1);
    const missing = fakeGithub(() => json(fixture("graphql-pull-request-not-found.json")));
    expect(await host(missing).changeRequest("github.com/acme/picking", 999)).toEqual({
      ok: true,
      value: null,
    });
  });

  it("el CI de un SHA trae los intentos anteriores de un run relanzado", async () => {
    const fake = fakeGithub(
      () => json({}),
      (call) => {
        if (call.path.startsWith("/repos/acme/picking/commits/4b89802/check-suites")) {
          return json(fixture("rest-check-suites.json"));
        }
        if (call.path.startsWith("/repos/acme/picking/actions/runs?head_sha=4b89802")) {
          return json(fixture("rest-workflow-runs.json"));
        }
        if (call.path === "/repos/acme/picking/actions/runs/49540152867/attempts/1") {
          return json(fixture("rest-workflow-run-attempt-1.json"));
        }
        return null;
      },
    );
    const r = await host(fake).checks("github.com/acme/picking", "4b89802");
    expect(r.ok && r.value.map((c) => [c.kind, c.name, c.conclusion, c.attempt])).toEqual([
      ["check_suite", "Vercel", "failure", 1],
      ["workflow_run", "CI", "success", 2],
      ["workflow_run", "CI", "failure", 1],
    ]);
    // Sin Actions en el repo (404): sin CI, no es un error.
    const none = await host(fakeGithub(() => json({}))).checks("github.com/acme/picking", "x");
    expect(none).toEqual({ ok: true, value: [] });
  });

  it("comentario: busca el marcador entre los de bots, lo crea y lo edita", async () => {
    expect(
      findMarkedComment(fixture("rest-issue-comments.json"), "<!-- forge:pr-cost -->"),
    ).toEqual({
      ok: true,
      value: { found: "2003", count: 3 },
    });
    const fake = fakeGithub(
      () => json({}),
      (call) => {
        if (call.path.startsWith("/repos/acme/picking/issues/88/comments?")) {
          return json(fixture("rest-issue-comments.json"));
        }
        if (call.path === "/repos/acme/picking/issues/88/comments" && call.method === "POST") {
          return json(fixture("rest-issue-comment-created.json"), 201);
        }
        if (call.path === "/repos/acme/picking/issues/comments/2003" && call.method === "PATCH") {
          return json({ id: 2003 });
        }
        return null;
      },
    );
    const { comments } = app(fake);
    expect(await comments.find("github.com/acme/picking", 88, "<!-- forge:pr-cost -->")).toEqual({
      ok: true,
      value: "2003",
    });
    expect(await comments.create("github.com/acme/picking", 88, "cuerpo")).toEqual({
      ok: true,
      value: "2004",
    });
    expect(await comments.update("github.com/acme/picking", "2003", "cuerpo")).toEqual({
      ok: true,
      value: true,
    });
    // Borrado a mano en GitHub: 404 → false (se busca o se crea otro).
    expect(await comments.update("github.com/acme/picking", "9999", "cuerpo")).toEqual({
      ok: true,
      value: false,
    });
    const post = fake.calls.find((c) => c.method === "POST" && c.path.endsWith("/comments"));
    expect(post?.body).toEqual({ body: "cuerpo" });
    // Sin permiso de escritura: error, no un comentario «creado».
    const denied = app(
      fakeGithub(
        () => json({}),
        () => json({ message: "Forbidden" }, 403),
      ),
    );
    expect((await denied.comments.create("github.com/acme/picking", 88, "x")).ok).toBe(false);
  });
});
