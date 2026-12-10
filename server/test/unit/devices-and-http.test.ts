import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { type Device, deviceToReuse } from "../../src/modules/identity/domain/device.ts";
import type { PersonId } from "../../src/modules/identity/domain/person.ts";
import { unknownFields } from "../../src/modules/usage/adapters/in/http.ts";
import { usageEventV1Schema } from "../../src/shared/contracts/usage-event.v1.gen.ts";
import { readLimitedBody } from "../../src/shared/http/limited-body.ts";
import { fixedWindowLimiter } from "../../src/shared/http/rate-limit.ts";
import type { Clock, Id } from "../../src/shared/kernel/index.ts";

const ANA = "p-ana" as PersonId;
const device = (over: Partial<Device> = {}): Device => ({
  id: "d-1" as Id<"Device">,
  personId: ANA,
  label: "portatil",
  os: "linux",
  arch: "amd64",
  machineHash: "h",
  createdAt: new Date(),
  revokedAt: null,
  ...over,
});

describe("deviceToReuse (D123)", () => {
  it("reutiliza el deviceId guardado si es de la persona y está vivo", () => {
    const claimed = device();
    expect(deviceToReuse(ANA, claimed, null)).toBe(claimed);
  });
  it("si el guardado es de otra persona o está revocado, casa por máquina", () => {
    const sameMachine = device({ id: "d-2" as Id<"Device"> });
    expect(deviceToReuse(ANA, device({ personId: "p-luis" as PersonId }), sameMachine)).toBe(
      sameMachine,
    );
    expect(deviceToReuse(ANA, device({ revokedAt: new Date() }), sameMachine)).toBe(sameMachine);
  });
  it("sin ninguno vivo → crear otro", () => {
    expect(deviceToReuse(ANA, device({ revokedAt: new Date() }), null)).toBeNull();
    expect(deviceToReuse(ANA, null, null)).toBeNull();
  });
});

describe("fixedWindowLimiter", () => {
  it("deja pasar el límite por ventana y clave, y luego pide esperar", () => {
    let now = 0;
    const clock: Clock = { now: () => new Date(now) };
    const limiter = fixedWindowLimiter({ limit: 2, windowMs: 60_000, clock });
    expect(limiter.hit("a").allowed).toBe(true);
    expect(limiter.hit("a").allowed).toBe(true);
    expect(limiter.hit("b").allowed).toBe(true);
    now = 15_000;
    expect(limiter.hit("a")).toEqual({ allowed: false, retryAfter: 45 });
    now = 60_000;
    expect(limiter.hit("a").allowed).toBe(true);
  });
});

describe("unknownFields (D112)", () => {
  it("lista los campos desconocidos, también anidados, y nada si no los hay", () => {
    const event = {
      eventId: "x",
      nuevo: 1,
      tokens: { input: 1, thinking: 2 },
      session: { externalId: "s", title: null },
    };
    expect(unknownFields(usageEventV1Schema, event).sort()).toEqual(["nuevo", "tokens.thinking"]);
    expect(unknownFields(usageEventV1Schema, { tokens: { input: 1 } })).toEqual([]);
  });
});

describe("readLimitedBody", () => {
  const limits = { maxRawBytes: 100, maxDecodedBytes: 1000 };
  const req = (body: Uint8Array | string, encoding?: string) =>
    new Request("http://x/", {
      method: "POST",
      body,
      headers: encoding ? { "content-encoding": encoding } : {},
    });

  it("lee texto plano y gzip", async () => {
    expect(await readLimitedBody(req("hola"), limits)).toEqual({ ok: true, value: "hola" });
    const gz = await readLimitedBody(req(gzipSync("hola gzip"), "gzip"), limits);
    expect(gz).toEqual({ ok: true, value: "hola gzip" });
  });

  it("corta al pasar del límite comprimido o descomprimido", async () => {
    const big = "a".repeat(5000);
    expect(await readLimitedBody(req(big), limits)).toEqual({
      ok: false,
      error: { kind: "too_large" },
    });
    // 5000 «a» comprimen a menos de 100 bytes, pero descomprimidos pasan de 1000.
    const bomb = gzipSync(big);
    expect(bomb.byteLength).toBeLessThan(100);
    expect(await readLimitedBody(req(bomb, "gzip"), limits)).toEqual({
      ok: false,
      error: { kind: "too_large" },
    });
  });

  it("gzip roto → malformed; otra codificación → unsupported_encoding", async () => {
    expect((await readLimitedBody(req("no es gzip", "gzip"), limits)).ok).toBe(false);
    expect(await readLimitedBody(req("x", "br"), limits)).toEqual({
      ok: false,
      error: { kind: "unsupported_encoding", encoding: "br" },
    });
  });
});
