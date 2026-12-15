// Reglas puras del catálogo: clientes (D86), destino de una tarea que desaparece (D119), error de los
// work items, qué cambio afecta a la imputación, rango de horas (D146), clave de Redmine (D120) y
// anillo de claves (10 § Seguridad).
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { timeEntriesFrom } from "../../src/modules/catalog/application/sync-tracker.ts";
import {
  affectsAttribution,
  fateOfMissing,
  type UpstreamTask,
  workItemErrorAfterSync,
} from "../../src/modules/catalog/domain/charge-code.ts";
import {
  type Client,
  type ClientId,
  canArchive,
  clientName,
} from "../../src/modules/catalog/domain/client.ts";
import {
  type ExternalProject,
  isOffered,
  isUndecided,
  type ProjectId,
  recentHoursFrom,
} from "../../src/modules/catalog/domain/project.ts";
import {
  chargeCodeFieldOf,
  fieldChanged,
  isTaskRef,
  linkAffectsAttribution,
  linkOf,
} from "../../src/modules/catalog/domain/work-item.ts";
import type { Person, PersonId } from "../../src/modules/identity/domain/person.ts";
import { checkTrackerAccount } from "../../src/modules/identity/domain/tracker-account.ts";
import { parseKeyRing } from "../../src/shared/crypto/key-ring.ts";
import type { Day } from "../../src/shared/kernel/index.ts";

const client = (over: Partial<Client> = {}): Client => ({
  id: "c1" as ClientId,
  name: "San Miguel",
  internal: false,
  archivedAt: null,
  ...over,
});

describe("clientes (D86)", () => {
  it("nombre limpio, no vacío y hasta 120 caracteres", () => {
    expect(clientName("  San   Miguel ")).toEqual({ ok: true, value: "San Miguel" });
    expect(clientName("   ").ok).toBe(false);
    expect(clientName("x".repeat(121)).ok).toBe(false);
  });

  it("solo se archiva sin proyectos y nunca el interno", () => {
    expect(canArchive(client(), 0).ok).toBe(true);
    expect(canArchive(client(), 2)).toEqual({
      ok: false,
      error: { kind: "has_projects", projects: 2 },
    });
    expect(canArchive(client({ internal: true }), 0)).toEqual({
      ok: false,
      error: { kind: "internal_client" },
    });
  });
});

describe("tarea que desaparece de su proyecto (D119)", () => {
  const catalog = new Map([["433", "p2" as ProjectId]]);
  const task = (projectExternalId: string): UpstreamTask => ({
    externalId: "4523",
    projectExternalId,
    name: "Backend",
    closed: false,
    assigneeExternalUser: null,
    estimatedHours: null,
  });

  it("404 → borrada; oculta o en un proyecto fuera del catálogo → unknown_project", () => {
    expect(fateOfMissing({ kind: "gone" }, catalog)).toEqual({
      kind: "deleted",
      error: "not_found",
    });
    expect(fateOfMissing({ kind: "hidden" }, catalog)).toEqual({
      kind: "deleted",
      error: "unknown_project",
    });
    expect(fateOfMissing({ kind: "found", task: task("999") }, catalog)).toEqual({
      kind: "deleted",
      error: "unknown_project",
    });
  });

  it("en otro proyecto del catálogo → movida", () => {
    expect(fateOfMissing({ kind: "found", task: task("433") }, catalog)).toMatchObject({
      kind: "moved",
      projectId: "p2",
    });
  });

  it("error de sus work items: borrada > cerrada > ninguno", () => {
    expect(workItemErrorAfterSync("closed", "not_found")).toBe("not_found");
    expect(workItemErrorAfterSync("closed", false)).toBe("closed");
    expect(workItemErrorAfterSync("open", false)).toBeNull();
  });

  it("afecta a la imputación: proyecto, estado o borrado; el nombre no", () => {
    const base = { projectId: "p1" as ProjectId, status: "open" as const, deletedAt: null };
    expect(affectsAttribution(null, base)).toBe(false);
    expect(affectsAttribution(base, base)).toBe(false);
    expect(affectsAttribution(base, { ...base, status: "closed" })).toBe(true);
    expect(affectsAttribution(base, { ...base, projectId: "p2" as ProjectId })).toBe(true);
    expect(affectsAttribution(base, { ...base, deletedAt: new Date() })).toBe(true);
  });
});

describe("rango de horas (D146)", () => {
  it("desde el primer día del mes anterior", () => {
    expect(timeEntriesFrom("2026-12-11" as Day)).toBe("2026-11-01");
    expect(timeEntriesFrom("2027-01-01" as Day)).toBe("2026-12-01");
    expect(timeEntriesFrom("2026-03-31" as Day)).toBe("2026-02-01");
  });
});

describe("candidatos por decidir (D147, D148)", () => {
  const candidate = (over: Partial<ExternalProject> = {}): ExternalProject => ({
    externalId: "412",
    name: "VW · Picking",
    identifier: "vw-picking",
    lastSeenAt: new Date("2026-12-11T10:00:00Z"),
    dismissedAt: null,
    projectId: null,
    lastHoursOn: "2026-12-09" as Day,
    closed: false,
    hasChildren: false,
    ...over,
  });
  const today = "2026-12-11" as Day;

  it("la ventana son los 60 días que acaban hoy", () => {
    expect(recentHoursFrom(today)).toBe("2026-10-13");
  });

  it("solo con horas recientes, sin alta y sin descartar", () => {
    expect(isUndecided(candidate(), today)).toBe(true);
    expect(isUndecided(candidate({ lastHoursOn: "2026-10-13" as Day }), today)).toBe(true);
    expect(isUndecided(candidate({ lastHoursOn: "2026-10-12" as Day }), today)).toBe(false);
    expect(isUndecided(candidate({ lastHoursOn: null }), today)).toBe(false);
    expect(isUndecided(candidate({ dismissedAt: new Date() }), today)).toBe(false);
    expect(isUndecided(candidate({ projectId: "p" as ProjectId }), today)).toBe(false);
  });

  it("no se ofrecen los que agrupan subproyectos ni los cerrados, salvo si ya están dados de alta (D149)", () => {
    expect(isUndecided(candidate({ hasChildren: true }), today)).toBe(false);
    expect(isUndecided(candidate({ closed: true }), today)).toBe(false);
    expect(isOffered(candidate())).toBe(true);
    expect(isOffered(candidate({ hasChildren: true }))).toBe(false);
    expect(isOffered(candidate({ closed: true }))).toBe(false);
    expect(isOffered(candidate({ closed: true, projectId: "p" as ProjectId }))).toBe(true);
  });
});

describe("clave de Redmine (D120)", () => {
  const person: Person = {
    id: "p1" as PersonId,
    subject: "ana",
    email: "ana.garcia@hiberus.com",
    name: "Ana",
    createdAt: new Date(),
    deactivatedAt: null,
    onboardingIntroAt: null,
    onboardingDismissedAt: null,
  };
  const account = { userId: 57, login: "ana.garcia", email: "Ana.Garcia@Hiberus.com" };
  const check = (over: Partial<Parameters<typeof checkTrackerAccount>[0]> = {}) =>
    checkTrackerAccount({
      person,
      account,
      currentUserId: null,
      takenBy: null,
      hasSentEntries: false,
      ...over,
    });

  it("el email coincide sin distinguir mayúsculas", () => {
    expect(check().ok).toBe(true);
    expect(check({ account: { ...account, email: "marta@hiberus.com" } })).toMatchObject({
      ok: false,
      error: { kind: "email_mismatch" },
    });
  });

  it("sin email publicado → email_hidden, no «de otra persona»", () => {
    expect(check({ account: { ...account, email: "" } })).toEqual({
      ok: false,
      error: { kind: "email_hidden" },
    });
  });

  it("renovar la de la misma cuenta vale; cambiar de cuenta con horas enviadas, no", () => {
    expect(check({ currentUserId: 57, hasSentEntries: true }).ok).toBe(true);
    expect(check({ currentUserId: 12, hasSentEntries: false }).ok).toBe(true);
    expect(check({ currentUserId: 12, hasSentEntries: true })).toEqual({
      ok: false,
      error: { kind: "account_changed" },
    });
    expect(check({ takenBy: "p9" as PersonId })).toEqual({
      ok: false,
      error: { kind: "account_taken" },
    });
  });
});

describe("anillo de claves", () => {
  const key = () => randomBytes(32).toString("base64");

  it("cifra con la activa y descifra con la versión guardada tras rotar", () => {
    const k1 = key();
    const v1 = parseKeyRing(`1:${k1}`);
    if (!v1.ok) throw new Error(v1.error);
    const sealed = v1.value.seal("secreto");
    expect(sealed.keyVersion).toBe("1");
    expect(sealed.ciphertext.toString("utf8")).not.toContain("secreto");
    const v2 = parseKeyRing(`2:${key()}, 1:${k1}`);
    if (!v2.ok) throw new Error(v2.error);
    expect(v2.value.open(sealed)).toEqual({ ok: true, value: "secreto" });
    expect(v2.value.seal("x").keyVersion).toBe("2");
  });

  it("versión desconocida o texto alterado → error, no excepción", () => {
    const ring = parseKeyRing(`1:${key()}`);
    if (!ring.ok) throw new Error(ring.error);
    const sealed = ring.value.seal("secreto");
    expect(ring.value.open({ ...sealed, keyVersion: "9" })).toEqual({
      ok: false,
      error: { kind: "unknown_key_version" },
    });
    const tampered = Buffer.from(sealed.ciphertext);
    tampered[14] = (tampered[14] ?? 0) ^ 1;
    expect(ring.value.open({ ...sealed, ciphertext: tampered })).toEqual({
      ok: false,
      error: { kind: "corrupt" },
    });
  });

  it("anillo mal formado → error de configuración", () => {
    expect(parseKeyRing("no").ok).toBe(false);
    expect(parseKeyRing("").ok).toBe(false);
    expect(parseKeyRing("1:corta").ok).toBe(false);
    expect(parseKeyRing(`1:${key()},1:${key()}`).ok).toBe(false);
  });
});

describe("campo «Redmine» de una issue (D67)", () => {
  const CC = "01938000-0000-7000-8000-0000000000cc" as never;

  it("vacío, un id, o valores distintos en varios Projects (conflicto)", () => {
    expect(chargeCodeFieldOf([])).toEqual({ kind: "empty" });
    expect(chargeCodeFieldOf(["4521", "4521"])).toEqual({ kind: "ref", ref: "4521" });
    expect(chargeCodeFieldOf(["4521", "4600"])).toEqual({ kind: "conflict" });
  });

  it("solo un entero positivo es un id de tarea", () => {
    expect(isTaskRef("4521")).toBe(true);
    for (const bad of ["0", "-3", "4521.5", "045", "", "1e3"]) expect(isTaskRef(bad)).toBe(false);
  });

  it("el enlace: partida abierta sin error; cerrada o borrada con su motivo; desconocida sin partida", () => {
    const ref = { kind: "ref", ref: "4521" } as const;
    expect(linkOf({ kind: "empty" }, null)).toEqual({ chargeCodeId: null, error: null, ref: null });
    expect(linkOf({ kind: "conflict" }, null)).toEqual({
      chargeCodeId: null,
      error: "conflict",
      ref: null,
    });
    expect(linkOf(ref, { kind: "known", id: CC, status: "open", deleted: false })).toEqual({
      chargeCodeId: CC,
      error: null,
      ref: "4521",
    });
    expect(linkOf(ref, { kind: "known", id: CC, status: "closed", deleted: false })).toMatchObject({
      chargeCodeId: CC,
      error: "closed",
    });
    expect(linkOf(ref, { kind: "known", id: CC, status: "open", deleted: true })).toMatchObject({
      error: "not_found",
    });
    expect(linkOf(ref, { kind: "unknown_project" })).toEqual({
      chargeCodeId: null,
      error: "unknown_project",
      ref: "4521",
    });
    expect(linkOf(ref, { kind: "not_found" })).toMatchObject({
      chargeCodeId: null,
      error: "not_found",
    });
  });

  it("solo se vuelve a resolver si el campo cambió; solo recalcula si cambia la partida", () => {
    const stored = { chargeCodeId: CC, error: null, ref: "4521" };
    expect(fieldChanged(null, { kind: "empty" })).toBe(true);
    expect(fieldChanged(stored, { kind: "ref", ref: "4521" })).toBe(false);
    expect(fieldChanged(stored, { kind: "ref", ref: "4600" })).toBe(true);
    expect(fieldChanged(stored, { kind: "empty" })).toBe(true);
    expect(fieldChanged({ chargeCodeId: null, error: null, ref: null }, { kind: "empty" })).toBe(
      false,
    );
    expect(
      fieldChanged({ chargeCodeId: null, error: "conflict", ref: null }, { kind: "conflict" }),
    ).toBe(false);
    expect(linkAffectsAttribution(stored, { ...stored, error: "closed" })).toBe(false);
    expect(linkAffectsAttribution(stored, { chargeCodeId: null, error: null, ref: null })).toBe(
      true,
    );
    expect(linkAffectsAttribution(null, stored)).toBe(true);
  });
});
