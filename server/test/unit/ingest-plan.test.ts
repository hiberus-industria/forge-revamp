import { describe, expect, it } from "vitest";
import { subscriptionFor } from "../../src/modules/usage/domain/channel.ts";
import {
  classifyReingest,
  type DeviceId,
  type IncomingUsage,
  isBeforeLaunch,
  isFromTheFuture,
  type PersonId,
  planIngest,
  type StoredUsage,
} from "../../src/modules/usage/domain/usage-event.ts";
import { type Day, type Id, startOfDay } from "../../src/shared/kernel/index.ts";

const ANA = "00000000-0000-7000-8000-0000000000a1" as PersonId;
const LUIS = "00000000-0000-7000-8000-0000000000b2" as PersonId;
const DEVICE = "00000000-0000-7000-8000-0000000000d1" as DeviceId;
const NEW_DEVICE = "00000000-0000-7000-8000-0000000000d2" as DeviceId;

const usage = (over: Partial<IncomingUsage> = {}, eventId = "sha256:a"): IncomingUsage => ({
  eventId,
  parserRev: 1,
  toolVersion: "2.1.0",
  identity: {
    occurredAt: new Date("2026-12-05T10:00:00Z"),
    deviceId: DEVICE,
    toolKind: "claude_code",
    session: { externalId: "s1", parentExternalId: null },
    context: { repo: "github.com/x/y", branch: "56-boton", path: "~/dev/y", pathKind: "posix" },
    providerRaw: "anthropic",
  },
  measures: {
    modelRaw: "claude-sonnet-5-5",
    tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, reasoning: 0 },
    reportedCostUsd: null,
    reportedCredits: null,
    speed: "standard",
    durationMs: 100,
    initiator: "agent",
    effort: null,
    contextLimit: null,
    estimated: false,
  },
  ...over,
});

const stored = (u: IncomingUsage, personId = ANA): StoredUsage => ({
  id: "00000000-0000-7000-8000-0000000000e1" as Id<"UsageEvent">,
  eventId: u.eventId,
  personId,
  parserRev: u.parserRev,
  identity: u.identity,
  measures: u.measures,
});

const higher = (u: IncomingUsage, over: Partial<IncomingUsage> = {}): IncomingUsage => ({
  ...u,
  parserRev: u.parserRev + 1,
  measures: { ...u.measures, tokens: { ...u.measures.tokens, output: 50 } },
  ...over,
});

describe("isBeforeLaunch (D214)", () => {
  it("compara por día de Madrid: el del lanzamiento entra desde las 00:00", () => {
    const launch = startOfDay("2027-01-20" as Day);
    expect(isBeforeLaunch(new Date("2027-01-19T22:59:59.999Z"), launch)).toBe(true);
    expect(isBeforeLaunch(new Date("2027-01-19T23:00:00Z"), launch)).toBe(false);
  });

  it("sin fecha de lanzamiento no hay corte", () => {
    expect(isBeforeLaunch(new Date("2020-01-01T00:00:00Z"), null)).toBe(false);
  });
});

describe("classifyReingest (D114)", () => {
  const base = usage();
  const saved = stored(base);

  it("de otra persona → conflict", () => {
    expect(classifyReingest(stored(base, LUIS), higher(base), ANA)).toEqual({
      kind: "rejected",
      reason: "conflict",
    });
  });

  it("mismo parserRev o menor → duplicated", () => {
    expect(classifyReingest(saved, base, ANA).kind).toBe("duplicated");
    expect(classifyReingest({ ...saved, parserRev: 3 }, higher(base), ANA).kind).toBe("duplicated");
  });

  it("parserRev mayor con las mismas partes inmutables → superseded", () => {
    expect(classifyReingest(saved, higher(base), ANA).kind).toBe("superseded");
  });

  it("parserRev mayor desde otro dispositivo de la misma persona → superseded", () => {
    const next = higher(base, { identity: { ...base.identity, deviceId: NEW_DEVICE } });
    expect(classifyReingest(saved, next, ANA).kind).toBe("superseded");
  });

  it.each([
    ["occurredAt", { occurredAt: new Date("2026-12-05T10:00:01Z") }],
    ["provider", { providerRaw: "github-copilot" }],
    ["session", { session: { externalId: "s2", parentExternalId: null } }],
    ["context", { context: { ...base.identity.context, branch: "otra" } }],
  ])("parserRev mayor con otro %s → immutable_changed", (_, change) => {
    const next = higher(base, { identity: { ...base.identity, ...change } });
    expect(classifyReingest(saved, next, ANA)).toEqual({
      kind: "rejected",
      reason: "immutable_changed",
    });
  });
});

describe("planIngest", () => {
  it("nuevos → accepted e insertados", () => {
    const plan = planIngest([usage({}, "sha256:a"), usage({}, "sha256:b")], new Map(), ANA);
    expect(plan.outcomes).toEqual([{ kind: "accepted" }, { kind: "accepted" }]);
    expect(plan.inserts.map((u) => u.eventId)).toEqual(["sha256:a", "sha256:b"]);
    expect(plan.replacements).toEqual([]);
  });

  it("repetido dentro del lote: el segundo es duplicated; con parserRev mayor sustituye al nuevo", () => {
    const a = usage();
    expect(planIngest([a, a], new Map(), ANA).outcomes.map((o) => o.kind)).toEqual([
      "accepted",
      "duplicated",
    ]);
    const plan = planIngest([a, higher(a)], new Map(), ANA);
    expect(plan.outcomes.map((o) => o.kind)).toEqual(["accepted", "superseded"]);
    expect(plan.inserts).toEqual([higher(a)]);
  });

  it("repetido en el lote desde otro dispositivo: conserva el primero", () => {
    const a = usage();
    const moved = higher(a, { identity: { ...a.identity, deviceId: NEW_DEVICE } });
    const plan = planIngest([a, moved], new Map(), ANA);
    expect(plan.outcomes.map((o) => o.kind)).toEqual(["accepted", "superseded"]);
    expect(plan.inserts).toEqual([higher(a)]);
  });

  it("guardado y parserRev mayor → una sustitución con las medidas nuevas", () => {
    const a = usage();
    const plan = planIngest([higher(a)], new Map([[a.eventId, stored(a)]]), ANA);
    expect(plan.outcomes).toEqual([{ kind: "superseded" }]);
    expect(plan.inserts).toEqual([]);
    expect(plan.replacements).toHaveLength(1);
    expect(plan.replacements[0]?.parserRev).toBe(2);
    expect(plan.replacements[0]?.measures.tokens.output).toBe(50);
  });

  it("dos revisiones mayores en el mismo lote: gana la última, la repetida es duplicated", () => {
    const a = usage();
    const r2 = higher(a);
    const r3 = higher(r2);
    const plan = planIngest([r2, r3, r2], new Map([[a.eventId, stored(a)]]), ANA);
    expect(plan.outcomes.map((o) => o.kind)).toEqual(["superseded", "superseded", "duplicated"]);
    expect(plan.replacements.map((r) => r.parserRev)).toEqual([3]);
  });
});

describe("isFromTheFuture (D114)", () => {
  const now = new Date("2026-12-10T10:00:00Z");
  it("más de 1 h por delante → sí; 1 h justa o menos → no", () => {
    expect(isFromTheFuture(new Date("2026-12-10T12:00:00Z"), now)).toBe(true);
    expect(isFromTheFuture(new Date("2026-12-10T11:00:00Z"), now)).toBe(false);
    expect(isFromTheFuture(new Date("2026-12-01T00:00:00Z"), now)).toBe(false);
  });
});

describe("subscriptionFor (D58)", () => {
  const copilot = "sub-copilot" as never;
  const claude = "sub-claude" as never;
  const mappings = [
    { toolKind: "claude_code", providerRaw: "*", subscriptionId: claude },
    { toolKind: "claude_code", providerRaw: "github-copilot", subscriptionId: copilot },
    { toolKind: "opencode", providerRaw: "github-copilot", subscriptionId: copilot },
  ];
  it("la entrada exacta gana al comodín", () => {
    expect(subscriptionFor(mappings, "claude_code", "github-copilot")).toBe(copilot);
    expect(subscriptionFor(mappings, "claude_code", "anthropic")).toBe(claude);
  });
  it("sin entrada ni comodín → null", () => {
    expect(subscriptionFor(mappings, "opencode", "opencode-go")).toBeNull();
    expect(subscriptionFor(mappings, "kiro", "aws")).toBeNull();
  });
});
