// ACL de GitHub (04 § GitHub): traduce las respuestas de la API (GraphQL y REST) y los payloads de
// los webhooks a los tipos del catálogo. Solo metadatos: títulos, estados, ramas y el campo
// «Redmine»; nunca cuerpos de issues ni comentarios (D4).
import { z } from "zod";
import type {
  CodeHostSignal,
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
  repository { databaseId nameWithOwner defaultBranchRef { name } }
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

const issueNode = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  state: z.enum(["OPEN", "CLOSED"]),
  stateReason: z.string().nullable().optional(),
  closedAt: z.iso.datetime().nullable(),
  updatedAt: z.iso.datetime(),
  repository: z.object({
    databaseId: z.number().int().positive(),
    nameWithOwner: z.string().min(3),
    defaultBranchRef: z.object({ name: z.string() }).nullable(),
  }),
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
  repository: {
    externalId: n.repository.databaseId,
    canonical: canonicalOf(n.repository.nameWithOwner),
    defaultBranch: n.repository.defaultBranchRef?.name ?? null,
  },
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
});

const toRepository = (r: z.output<typeof restRepository>): UpstreamRepository => ({
  externalId: r.id,
  canonical: canonicalOf(r.full_name),
  defaultBranch: r.default_branch ?? null,
});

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

const projectItemPayload = z.object({
  projects_v2_item: z.object({ content_type: z.string(), content_node_id: z.string().min(1) }),
});

/**
 * Aviso de un webhook (D121): `null` si el evento no le interesa a P2.3c (PRs, CI, `ping`, ramas
 * de etiquetas…), un error si el payload no tiene la forma esperada.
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
    default:
      return ok(null);
  }
};
