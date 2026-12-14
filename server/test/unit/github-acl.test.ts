// ACL de GitHub (04 § ACL de GitHub) con fixtures anonimizados: issues por GraphQL (ramas
// vinculadas, campo «Redmine», reaperturas), repos por REST, avisos de webhook (D121), firma HMAC
// y el cliente con la App (token de la instalación, paginación, NOT_FOUND, límites).
import { createHmac, generateKeyPairSync } from "node:crypto";
import { decodeProtectedHeader, jwtVerify } from "jose";
import { describe, expect, it } from "vitest";
import { githubCodeHost, parsePrivateKey } from "../../src/integrations/github/client.ts";
import {
  translateInstallationRepositories,
  translateIssuePage,
  translateRepository,
  translateWebhook,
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
          { externalId: 900001, canonical: "github.com/acme/picking", defaultBranch: "main" },
          { externalId: 900002, canonical: "github.com/acme/osiris", defaultBranch: "develop" },
        ],
      },
    });
    expect(translateRepository(fixture("rest-repository.json"))).toEqual({
      ok: true,
      value: {
        externalId: 900001,
        canonical: "github.com/acme/picking-app",
        defaultBranch: "main",
      },
    });
  });
});

describe("traductor: webhooks (D121)", () => {
  const picking = {
    externalId: 900001,
    canonical: "github.com/acme/picking",
    defaultBranch: "main",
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
    expect(translateWebhook("pull_request", {}, AT)).toEqual({ ok: true, value: null });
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
    if (call.path === "/orgs/acme/installation") return json({ id: 600001 });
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
    const fake = fakeGithub(() => json({ data: { repository: { issue: null } } }));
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
    expect(issues.ok && issues.value.map((i) => i.number)).toEqual([56, 97, 63]);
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

  it("NOT_FOUND es `null`; FORBIDDEN (p. ej. sin permiso de Projects) corta", async () => {
    const missing = await host(
      fakeGithub(() => json(fixture("graphql-issue-not-found.json"))),
    ).issue("github.com/acme/picking", 999);
    expect(missing).toEqual({ ok: true, value: null });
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
