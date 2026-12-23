import { describe, expect, it } from "vitest";
import { authenticate } from "../../src/modules/identity/application/authenticate.ts";
import type {
  NewPerson,
  PersonRepository,
  TokenError,
} from "../../src/modules/identity/application/ports.ts";
import type {
  Person,
  PersonId,
  VerifiedIdentity,
} from "../../src/modules/identity/domain/person.ts";
import { err, fixedClock, ok } from "../../src/shared/kernel/index.ts";

const memoryPersons = (): PersonRepository & { all: Person[] } => {
  const all: Person[] = [];
  return {
    all,
    async findBySubject(subject) {
      return all.find((p) => p.subject === subject) ?? null;
    },
    async exists(id: PersonId) {
      return all.some((p) => p.id === id);
    },
    async upsert(p: NewPerson) {
      const person: Person = {
        ...p,
        deactivatedAt: null,
        onboardingIntroAt: null,
        onboardingDismissedAt: null,
      };
      all.push(person);
      return person;
    },
    async updateProfile(id: PersonId, profile) {
      const i = all.findIndex((p) => p.id === id);
      const updated = { ...(all[i] as Person), ...profile };
      all[i] = updated;
      return updated;
    },
    async markOnboarding(id: PersonId) {
      return all.find((p) => p.id === id) as Person;
    },
  };
};

const identity = (over: Partial<VerifiedIdentity> = {}): VerifiedIdentity => ({
  subject: "sub-1",
  email: "ana@example.com",
  name: "Ana",
  roles: ["user"],
  ...over,
});

const setup = (verified: VerifiedIdentity | TokenError) => {
  const persons = memoryPersons();
  const run = authenticate({
    persons,
    clock: fixedClock("2026-12-09T10:00:00Z"),
    identityProvider: { verify: async () => ("kind" in verified ? err(verified) : ok(verified)) },
  });
  return { persons, run };
};

describe("authenticate", () => {
  it("sin token → unauthenticated", async () => {
    const { run } = setup(identity());
    expect(await run(null)).toEqual({ ok: false, error: { kind: "unauthenticated" } });
  });

  it("token no válido → unauthenticated", async () => {
    const { run } = setup({ kind: "invalid_token" });
    expect(await run("x")).toEqual({ ok: false, error: { kind: "unauthenticated" } });
  });

  it("no se puede comprobar el token → provider_unavailable, no unauthenticated (D216)", async () => {
    const { run, persons } = setup({ kind: "provider_unavailable", reason: "fetch failed" });
    expect(await run("x")).toEqual({
      ok: false,
      error: { kind: "provider_unavailable", reason: "fetch failed" },
    });
    expect(persons.all).toHaveLength(0);
  });

  it("sin roles de Forge → forbidden y no crea la persona", async () => {
    const { run, persons } = setup(identity({ roles: [] }));
    expect(await run("x")).toEqual({ ok: false, error: { kind: "forbidden" } });
    expect(persons.all).toHaveLength(0);
  });

  it("crea la persona en el primer acceso y la reutiliza después", async () => {
    const { run, persons } = setup(identity());
    const first = await run("x");
    const second = await run("x");
    expect(first.ok && second.ok && first.value.person.id === second.value.person.id).toBe(true);
    expect(persons.all).toHaveLength(1);
    expect(persons.all[0]?.createdAt.toISOString()).toBe("2026-12-09T10:00:00.000Z");
  });

  it("copia el email y el nombre cuando cambian en el proveedor", async () => {
    const persons = memoryPersons();
    const clock = fixedClock("2026-12-09T10:00:00Z");
    const deps = (v: VerifiedIdentity) => ({
      persons,
      clock,
      identityProvider: { verify: async () => ok(v) },
    });
    await authenticate(deps(identity()))("x");
    const r = await authenticate(deps(identity({ name: "Ana B.", email: "ana.b@example.com" })))(
      "x",
    );
    expect(r.ok && r.value.person.name).toBe("Ana B.");
    expect(persons.all).toHaveLength(1);
  });

  it("persona desactivada → forbidden", async () => {
    const { run, persons } = setup(identity());
    await run("x");
    persons.all[0] = { ...(persons.all[0] as Person), deactivatedAt: new Date() };
    expect(await run("x")).toEqual({ ok: false, error: { kind: "forbidden" } });
  });
});
