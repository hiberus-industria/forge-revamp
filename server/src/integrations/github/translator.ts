// ACL de GitHub (04 § GitHub): traduce las respuestas de la API (GraphQL y REST) y los payloads de
// los webhooks a los tipos del catálogo. Solo metadatos: títulos, estados, ramas y el campo
// «Redmine»; nunca cuerpos de issues ni comentarios (D4).
import { z } from "zod";
import type {
  ChangeRequestState,
  CodeHostSignal,
  RepositoryVisibility,
  ReviewState,
  UpstreamChangeRequest,
  UpstreamCheck,
  UpstreamIssue,
  UpstreamRepository,
} from "../../modules/catalog/index.ts";
import { err, ok, type Result } from "../../shared/kernel/index.ts";

export interface TranslateError {
  readonly kind: "malformed";
  readonly reason: string;
}

const malformed = (what: string, error: z.ZodError): TranslateError => ({
  kind: "malformed",
  reason: `${what}: ${error.issues
    .slice(0, 3)
    .map((i) => `${i.path.join(".")} ${i.message}`)
    .join("; ")}`,
});

/** Nombre del campo numérico de los Projects con el id de la tarea Redmine (D67). */
export const CHARGE_CODE_FIELD = "Redmine";

/** Campos de una issue que lee Forge. Los límites de cada lista bastan para el uso real. */
export const ISSUE_FIELDS = `
fragment IssueFields on Issue {
  number title state stateReason closedAt updatedAt
  repository { databaseId nameWithOwner visibility defaultBranchRef { name } }
  issueType { name }
  labels(first: 50) { nodes { name } }
  linkedBranches(first: 20) { nodes { ref { name } } }
  projectItems(first: 20) {
    nodes { fieldValueByName(name: "${CHARGE_CODE_FIELD}") { __typename ... on ProjectV2ItemFieldNumberValue { number } } }
  }
  timelineItems(itemTypes: [REOPENED_EVENT], first: 50) {
    nodes { __typename ... on ReopenedEvent { id createdAt } }
  }
}`;

const canonicalOf = (nameWithOwner: string): string => `github.com/${nameWithOwner}`;

/** `github.com/org/repo` → `{ owner, name }`. */
export const ownerAndName = (canonical: string): { owner: string; name: string } | null => {
  const m = /^github\.com\/([^/]+)\/([^/]+)$/i.exec(canonical);
  return m ? { owner: m[1] as string, name: m[2] as string } : null;
};

const nodes = <T extends z.ZodType>(item: T) =>
  z.object({ nodes: z.array(item.nullable()) }).transform((c) => c.nodes.filter((n) => n !== null));

const VISIBILITIES = { PUBLIC: "public", PRIVATE: "private", INTERNAL: "internal" } as const;

const visibilityOf = (v: string | null | undefined): RepositoryVisibility | null => {
  const key = v?.toUpperCase();
  return key && key in VISIBILITIES ? VISIBILITIES[key as keyof typeof VISIBILITIES] : null;
};

const graphqlRepository = z.object({
  databaseId: z.number().int().positive(),
  nameWithOwner: z.string().min(3),
  visibility: z.string().nullable().optional(),
  defaultBranchRef: z.object({ name: z.string() }).nullable().optional(),
});

const fromGraphqlRepository = (r: z.output<typeof graphqlRepository>): UpstreamRepository => ({
  externalId: r.databaseId,
  canonical: canonicalOf(r.nameWithOwner),
  defaultBranch: r.defaultBranchRef?.name ?? null,
  ...(r.visibility ? { visibility: visibilityOf(r.visibility) } : {}),
});

const issueNode = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  state: z.enum(["OPEN", "CLOSED"]),
  stateReason: z.string().nullable().optional(),
  closedAt: z.iso.datetime().nullable(),
  updatedAt: z.iso.datetime(),
  repository: graphqlRepository,
  issueType: z.object({ name: z.string() }).nullable().optional(),
  labels: nodes(z.object({ name: z.string() })),
  linkedBranches: nodes(z.object({ ref: z.object({ name: z.string() }).nullable() })),
  projectItems: nodes(
    z.object({
      fieldValueByName: z
        .union([
          z.object({
            __typename: z.literal("ProjectV2ItemFieldNumberValue"),
            number: z.number().nullable(),
          }),
          z.object({ __typename: z.string() }),
        ])
        .nullable(),
    }),
  ),
  timelineItems: nodes(
    z.union([
      z.object({
        __typename: z.literal("ReopenedEvent"),
        id: z.string(),
        createdAt: z.iso.datetime(),
      }),
      z.object({ __typename: z.string() }),
    ]),
  ),
});

export type IssueNode = z.input<typeof issueNode>;

const STATE_REASONS = {
  COMPLETED: "completed",
  NOT_PLANNED: "not_planned",
  DUPLICATE: "duplicate",
} as const;

const toIssue = (n: z.output<typeof issueNode>): UpstreamIssue => ({
  repository: fromGraphqlRepository(n.repository),
  number: n.number,
  title: n.title,
  state: n.state === "OPEN" ? "open" : "closed",
  stateReason:
    n.state === "CLOSED" && n.stateReason && n.stateReason in STATE_REASONS
      ? STATE_REASONS[n.stateReason as keyof typeof STATE_REASONS]
      : null,
  closedAt: n.state === "CLOSED" && n.closedAt ? new Date(n.closedAt) : null,
  updatedAt: new Date(n.updatedAt),
  type: n.issueType?.name ?? null,
  labels: n.labels.map((l) => l.name),
  linkedBranches: n.linkedBranches.flatMap((b) => (b.ref ? [b.ref.name] : [])),
  // Un número no entero (4521.5) se pasa tal cual: no casa con ninguna tarea (`not_found`).
  chargeCodeRefs: n.projectItems.flatMap((p) =>
    p.fieldValueByName && "number" in p.fieldValueByName && p.fieldValueByName.number !== null
      ? [String(p.fieldValueByName.number)]
      : [],
  ),
  reopened: n.timelineItems.flatMap((e) =>
    "id" in e && "createdAt" in e ? [{ externalId: e.id, at: new Date(e.createdAt) }] : [],
  ),
});

export const translateIssue = (raw: unknown): Result<UpstreamIssue, TranslateError> => {
  const parsed = issueNode.safeParse(raw);
  return parsed.success ? ok(toIssue(parsed.data)) : err(malformed("issue", parsed.error));
};

const restIssue = z.object({ node_id: z.string().min(1) });

/** Id global de una issue leída por REST. */
export const translateIssueNodeId = (raw: unknown): Result<string, TranslateError> => {
  const parsed = restIssue.safeParse(raw);
  return parsed.success ? ok(parsed.data.node_id) : err(malformed("issue", parsed.error));
};

const issuePage = z.object({
  repository: z
    .object({
      issues: z.object({
        pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
        nodes: z.array(z.unknown()),
      }),
    })
    .nullable(),
});

export interface IssuePage {
  /** `null`: el repositorio no existe o la App no lo ve. */
  readonly issues: UpstreamIssue[] | null;
  readonly next: string | null;
}

export const translateIssuePage = (data: unknown): Result<IssuePage, TranslateError> => {
  const parsed = issuePage.safeParse(data);
  if (!parsed.success) return err(malformed("issues", parsed.error));
  const repo = parsed.data.repository;
  if (!repo) return ok({ issues: null, next: null });
  const issues: UpstreamIssue[] = [];
  for (const node of repo.issues.nodes) {
    const issue = translateIssue(node);
    if (!issue.ok) return issue;
    issues.push(issue.value);
  }
  const { hasNextPage, endCursor } = repo.issues.pageInfo;
  return ok({ issues, next: hasNextPage ? endCursor : null });
};

// ── REST ──────────────────────────────────────────────────────────────────────────────────────

const restRepository = z.object({
  id: z.number().int().positive(),
  full_name: z.string().min(3),
  default_branch: z.string().nullable().optional(),
  visibility: z.string().nullable().optional(),
  private: z.boolean().optional(),
});

const toRepository = (r: z.output<typeof restRepository>): UpstreamRepository => {
  // Sin `visibility`, `private: false` puede ser público o interno: se deja sin saber (no se comenta).
  const visibility = visibilityOf(r.visibility) ?? (r.private === true ? "private" : null);
  return {
    externalId: r.id,
    canonical: canonicalOf(r.full_name),
    defaultBranch: r.default_branch ?? null,
    ...(visibility ? { visibility } : {}),
  };
};

export const translateRepository = (raw: unknown): Result<UpstreamRepository, TranslateError> => {
  const parsed = restRepository.safeParse(raw);
  return parsed.success
    ? ok(toRepository(parsed.data))
    : err(malformed("repository", parsed.error));
};

const installationRepositories = z.object({
  total_count: z.number().int().nonnegative(),
  repositories: z.array(restRepository),
});

export const translateInstallationRepositories = (
  raw: unknown,
): Result<{ total: number; repositories: UpstreamRepository[] }, TranslateError> => {
  const parsed = installationRepositories.safeParse(raw);
  if (!parsed.success) return err(malformed("installation repositories", parsed.error));
  return ok({
    total: parsed.data.total_count,
    repositories: parsed.data.repositories.map(toRepository),
  });
};

// ── PRs (GraphQL) ─────────────────────────────────────────────────────────────────────────────

/** Campos de una PR que lee Forge (D90): nunca cuerpos de la PR ni de sus revisiones (D4). */
export const PULL_REQUEST_FIELDS = `
fragment PullRequestFields on PullRequest {
  number title state isDraft createdAt updatedAt mergedAt closedAt
  headRefName baseRefName headRefOid
  additions deletions changedFiles commits { totalCount }
  repository { databaseId nameWithOwner visibility defaultBranchRef { name } }
  closingIssuesReferences(first: 20) { nodes { number repository { databaseId nameWithOwner } } }
  reviews(first: 100) { nodes { id state submittedAt commit { oid } author { __typename login } } }
  timelineItems(itemTypes: [READY_FOR_REVIEW_EVENT], first: 20) {
    nodes { __typename ... on ReadyForReviewEvent { createdAt } }
  }
}`;

const REVIEW_STATES: Record<string, ReviewState> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes_requested",
  COMMENTED: "commented",
  DISMISSED: "dismissed",
};

const pullRequestNode = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  isDraft: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  mergedAt: z.iso.datetime().nullable(),
  closedAt: z.iso.datetime().nullable(),
  headRefName: z.string().min(1),
  baseRefName: z.string().min(1),
  headRefOid: z.string().min(1),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  changedFiles: z.number().int().nonnegative(),
  commits: z.object({ totalCount: z.number().int().nonnegative() }),
  repository: graphqlRepository,
  closingIssuesReferences: nodes(
    z.object({
      number: z.number().int().positive(),
      repository: graphqlRepository,
    }),
  ),
  reviews: nodes(
    z.object({
      id: z.string().min(1),
      state: z.string(),
      submittedAt: z.iso.datetime().nullable(),
      commit: z.object({ oid: z.string() }).nullable(),
      author: z.object({ __typename: z.string(), login: z.string() }).nullable(),
    }),
  ),
  timelineItems: nodes(
    z.union([
      z.object({ __typename: z.literal("ReadyForReviewEvent"), createdAt: z.iso.datetime() }),
      z.object({ __typename: z.string() }),
    ]),
  ),
});

const stateOf = (n: z.output<typeof pullRequestNode>): ChangeRequestState => {
  if (n.state === "MERGED") return "merged";
  if (n.state === "CLOSED") return "closed";
  return n.isDraft ? "draft" : "open";
};

const toChangeRequest = (n: z.output<typeof pullRequestNode>): UpstreamChangeRequest => {
  const createdAt = new Date(n.createdAt);
  const ready = n.timelineItems.flatMap((e) =>
    "createdAt" in e ? [new Date(e.createdAt as string)] : [],
  );
  const firstReady = ready.sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
  return {
    repository: fromGraphqlRepository(n.repository),
    number: n.number,
    title: n.title,
    state: stateOf(n),
    createdAt,
    // Nació lista si no hay evento «lista para revisión» y no es borrador.
    readyAt: firstReady ?? (n.isDraft ? null : createdAt),
    mergedAt: n.mergedAt ? new Date(n.mergedAt) : null,
    closedAt: n.state !== "OPEN" && n.closedAt ? new Date(n.closedAt) : null,
    updatedAt: new Date(n.updatedAt),
    headBranch: n.headRefName,
    baseBranch: n.baseRefName,
    headSha: n.headRefOid,
    additions: n.additions,
    deletions: n.deletions,
    changedFiles: n.changedFiles,
    commits: n.commits.totalCount,
    closingIssues: n.closingIssuesReferences.map((i) => ({
      repository: fromGraphqlRepository(i.repository),
      number: i.number,
    })),
    // Las pendientes (sin enviar) no cuentan. Humano = cuenta de usuario (04): apps y bots no.
    reviews: n.reviews.flatMap((r) => {
      const state = REVIEW_STATES[r.state];
      if (!state || !r.submittedAt) return [];
      return [
        {
          externalId: r.id,
          state,
          byBot: r.author?.__typename !== "User",
          commitSha: r.commit?.oid ?? null,
          submittedAt: new Date(r.submittedAt),
        },
      ];
    }),
  };
};

export const translateChangeRequest = (
  raw: unknown,
): Result<UpstreamChangeRequest, TranslateError> => {
  const parsed = pullRequestNode.safeParse(raw);
  return parsed.success
    ? ok(toChangeRequest(parsed.data))
    : err(malformed("pull request", parsed.error));
};

const pullRequestPage = z.object({
  repository: z
    .object({
      pullRequests: z.object({
        pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
        nodes: z.array(z.unknown()),
      }),
    })
    .nullable(),
});

export interface ChangeRequestPage {
  /** `null`: el repositorio no existe o la App no lo ve. */
  readonly changeRequests: UpstreamChangeRequest[] | null;
  readonly next: string | null;
}

/** Página de PRs ordenadas por actualización descendente. */
export const translateChangeRequestPage = (
  data: unknown,
): Result<ChangeRequestPage, TranslateError> => {
  const parsed = pullRequestPage.safeParse(data);
  if (!parsed.success) return err(malformed("pull requests", parsed.error));
  const repo = parsed.data.repository;
  if (!repo) return ok({ changeRequests: null, next: null });
  const out: UpstreamChangeRequest[] = [];
  for (const node of repo.pullRequests.nodes) {
    const cr = translateChangeRequest(node);
    if (!cr.ok) return cr;
    out.push(cr.value);
  }
  const { hasNextPage, endCursor } = repo.pullRequests.pageInfo;
  return ok({ changeRequests: out, next: hasNextPage ? endCursor : null });
};

// ── CI (REST): check suites y workflow runs de un SHA ─────────────────────────────────────────

/** Lo de Copilot (revisión, agente) no es CI del equipo (04). */
const COPILOT = /copilot/i;

const checkSuite = z.object({
  id: z.number().int().positive(),
  status: z.string().nullable(),
  conclusion: z.string().nullable(),
  head_sha: z.string().min(1),
  updated_at: z.iso.datetime(),
  app: z.object({ slug: z.string(), name: z.string() }).nullable(),
});

const checkSuites = z.object({
  total_count: z.number().int().nonnegative(),
  check_suites: z.array(checkSuite),
});

/**
 * Check suites terminadas de apps que no son Actions (de Actions se leen sus workflow runs, que
 * guardan cada intento) ni Copilot.
 */
export const translateCheckSuites = (
  raw: unknown,
): Result<{ total: number; checks: UpstreamCheck[] }, TranslateError> => {
  const parsed = checkSuites.safeParse(raw);
  if (!parsed.success) return err(malformed("check suites", parsed.error));
  const checks = parsed.data.check_suites.flatMap((s): UpstreamCheck[] => {
    if (s.status !== "completed" || !s.conclusion || !s.app) return [];
    if (s.app.slug === "github-actions" || COPILOT.test(s.app.slug)) return [];
    return [
      {
        headSha: s.head_sha,
        kind: "check_suite",
        externalId: String(s.id),
        name: s.app.name,
        conclusion: s.conclusion,
        attempt: 1,
        completedAt: new Date(s.updated_at),
      },
    ];
  });
  return ok({ total: parsed.data.total_count, checks });
};

const workflowRun = z.object({
  id: z.number().int().positive(),
  name: z.string().nullable(),
  event: z.string(),
  status: z.string().nullable(),
  conclusion: z.string().nullable(),
  run_attempt: z.number().int().positive(),
  head_sha: z.string().min(1),
  updated_at: z.iso.datetime(),
});

const workflowRuns = z.object({
  total_count: z.number().int().nonnegative(),
  workflow_runs: z.array(workflowRun),
});

/** Un intento terminado de un workflow run; `null` si no cuenta (sin terminar, de Copilot). */
const toRun = (r: z.output<typeof workflowRun>): UpstreamCheck | null => {
  if (r.status !== "completed" || !r.conclusion) return null;
  // Los agentes de Copilot corren como workflows `dynamic`.
  if (r.event === "dynamic" || COPILOT.test(r.name ?? "")) return null;
  return {
    headSha: r.head_sha,
    kind: "workflow_run",
    externalId: String(r.id),
    name: r.name ?? "",
    conclusion: r.conclusion,
    attempt: r.run_attempt,
    completedAt: new Date(r.updated_at),
  };
};

export interface WorkflowRunPage {
  readonly total: number;
  readonly runs: UpstreamCheck[];
  /** Runs relanzados: sus intentos anteriores se leen aparte (el listado da solo el último). */
  readonly retried: { readonly externalId: string; readonly attempts: number }[];
}

export const translateWorkflowRuns = (raw: unknown): Result<WorkflowRunPage, TranslateError> => {
  const parsed = workflowRuns.safeParse(raw);
  if (!parsed.success) return err(malformed("workflow runs", parsed.error));
  const runs: UpstreamCheck[] = [];
  const retried: { externalId: string; attempts: number }[] = [];
  for (const r of parsed.data.workflow_runs) {
    const run = toRun(r);
    if (run) runs.push(run);
    if (r.run_attempt > 1 && r.event !== "dynamic" && !COPILOT.test(r.name ?? "")) {
      retried.push({ externalId: String(r.id), attempts: r.run_attempt });
    }
  }
  return ok({ total: parsed.data.total_count, runs, retried });
};

/** `GET /actions/runs/{id}/attempts/{n}`. */
export const translateWorkflowRunAttempt = (
  raw: unknown,
): Result<UpstreamCheck | null, TranslateError> => {
  const parsed = workflowRun.safeParse(raw);
  return parsed.success ? ok(toRun(parsed.data)) : err(malformed("workflow run", parsed.error));
};

// ── Comentarios de la PR (REST) ───────────────────────────────────────────────────────────────

const issueComment = z.object({
  id: z.number().int().positive(),
  body: z.string().nullable().optional(),
  user: z.object({ type: z.string() }).nullable(),
});

/**
 * Del listado de comentarios, el de la App con el marcador (04): solo se miran los de bots y del
 * cuerpo solo si contiene el marcador; no se guarda nada más.
 */
export const findMarkedComment = (
  raw: unknown,
  marker: string,
): Result<{ readonly found: string | null; readonly count: number }, TranslateError> => {
  const parsed = z.array(issueComment).safeParse(raw);
  if (!parsed.success) return err(malformed("issue comments", parsed.error));
  const mine = parsed.data.find((c) => c.user?.type === "Bot" && c.body?.includes(marker));
  return ok({ found: mine ? String(mine.id) : null, count: parsed.data.length });
};

export const translateCreatedComment = (raw: unknown): Result<string, TranslateError> => {
  const parsed = issueComment.pick({ id: true }).safeParse(raw);
  return parsed.success ? ok(String(parsed.data.id)) : err(malformed("comment", parsed.error));
};

// ── Webhooks (D121): qué releer, nunca el estado del payload ──────────────────────────────────

const withRepository = z.object({ repository: restRepository });

const issuesPayload = withRepository.extend({
  action: z.string(),
  issue: z.object({ number: z.number().int().positive() }),
  changes: z
    .object({
      new_issue: z.object({ number: z.number().int().positive() }).optional(),
      new_repository: restRepository.optional(),
    })
    .optional(),
});

const createPayload = withRepository.extend({ ref: z.string().min(1), ref_type: z.string() });

const repositoryPayload = z.object({ action: z.string(), repository: restRepository });

const pullRequestPayload = withRepository.extend({
  pull_request: z.object({ number: z.number().int().positive() }),
});

/** `check_suite` y `workflow_run`: el SHA y la rama de la head que se relee (D121). */
const ciHead = z.object({ head_sha: z.string().min(1), head_branch: z.string().nullable() });
const checkSuitePayload = withRepository.extend({ action: z.string(), check_suite: ciHead });
const workflowRunPayload = withRepository.extend({ action: z.string(), workflow_run: ciHead });

const ciSignal = (
  repository: z.output<typeof restRepository>,
  action: string,
  head: z.output<typeof ciHead>,
): CodeHostSignal | null =>
  action === "completed"
    ? {
        kind: "checks",
        repository: toRepository(repository),
        headSha: head.head_sha,
        headBranch: head.head_branch,
      }
    : null;

const projectItemPayload = z.object({
  projects_v2_item: z.object({ content_type: z.string(), content_node_id: z.string().min(1) }),
});

/**
 * Aviso de un webhook (D121): `null` si el evento no le interesa a Forge (`ping`, ramas de
 * etiquetas, CI sin terminar…), un error si el payload no tiene la forma esperada.
 */
export const translateWebhook = (
  event: string,
  payload: unknown,
  receivedAt: Date,
): Result<CodeHostSignal | null, TranslateError> => {
  switch (event) {
    case "issues": {
      const p = issuesPayload.safeParse(payload);
      if (!p.success) return err(malformed("issues", p.error));
      const repository = toRepository(p.data.repository);
      const number = p.data.issue.number;
      if (p.data.action === "deleted") return ok({ kind: "issue_deleted", repository, number });
      if (p.data.action === "transferred") {
        const to = p.data.changes;
        if (!to?.new_issue || !to.new_repository) {
          return err({ kind: "malformed", reason: "issues.transferred sin changes.new_*" });
        }
        return ok({
          kind: "issue_transferred",
          repository,
          number,
          to: { repository: toRepository(to.new_repository), number: to.new_issue.number },
        });
      }
      return ok({ kind: "issue", repository, number });
    }
    case "create": {
      const p = createPayload.safeParse(payload);
      if (!p.success) return err(malformed("create", p.error));
      if (p.data.ref_type !== "branch") return ok(null);
      return ok({
        kind: "branch_created",
        repository: toRepository(p.data.repository),
        branch: p.data.ref,
        at: receivedAt.toISOString(),
      });
    }
    case "repository": {
      const p = repositoryPayload.safeParse(payload);
      if (!p.success) return err(malformed("repository", p.error));
      return ok({ kind: "repository", externalId: p.data.repository.id });
    }
    case "projects_v2_item": {
      const p = projectItemPayload.safeParse(payload);
      if (!p.success) return err(malformed("projects_v2_item", p.error));
      const item = p.data.projects_v2_item;
      return ok(
        item.content_type === "Issue"
          ? { kind: "project_item", nodeId: item.content_node_id }
          : null,
      );
    }
    case "pull_request":
    case "pull_request_review": {
      const p = pullRequestPayload.safeParse(payload);
      if (!p.success) return err(malformed(event, p.error));
      return ok({
        kind: "change_request",
        repository: toRepository(p.data.repository),
        number: p.data.pull_request.number,
      });
    }
    case "check_suite": {
      const p = checkSuitePayload.safeParse(payload);
      if (!p.success) return err(malformed(event, p.error));
      return ok(ciSignal(p.data.repository, p.data.action, p.data.check_suite));
    }
    case "workflow_run": {
      const p = workflowRunPayload.safeParse(payload);
      if (!p.success) return err(malformed(event, p.error));
      return ok(ciSignal(p.data.repository, p.data.action, p.data.workflow_run));
    }
    default:
      return ok(null);
  }
};
