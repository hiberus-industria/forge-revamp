import { describe, expect, it } from "vitest";
import {
  all,
  andThen,
  andThenAsync,
  err,
  fromPromise,
  fromThrowable,
  map,
  mapErr,
  match,
  ok,
  type Result,
  unwrapOr,
} from "../../src/shared/kernel/index.ts";

const half = (n: number): Result<number, "odd"> => (n % 2 === 0 ? ok(n / 2) : err("odd"));

describe("Result (D128)", () => {
  it("map y mapErr solo tocan su lado", () => {
    expect(map(ok(2), (n) => n + 1)).toEqual(ok(3));
    expect(map(err("x"), (n: number) => n + 1)).toEqual(err("x"));
    expect(mapErr(err("x"), (e) => e.toUpperCase())).toEqual(err("X"));
    expect(mapErr(ok(1), (e: string) => e.toUpperCase())).toEqual(ok(1));
  });

  it("andThen encadena y corta en el primer error", () => {
    expect(andThen(half(8), half)).toEqual(ok(2));
    expect(andThen(half(6), half)).toEqual(err("odd"));
    expect(andThen(half(3), half)).toEqual(err("odd"));
  });

  it("andThenAsync no ejecuta el paso siguiente si ya hay error", async () => {
    let called = false;
    const next = async (n: number) => {
      called = true;
      return ok(n);
    };
    expect(await andThenAsync(err("x"), next)).toEqual(err("x"));
    expect(called).toBe(false);
    expect(await andThenAsync(ok(1), next)).toEqual(ok(1));
  });

  it("match, unwrapOr y all", () => {
    expect(match(half(4), { ok: (v) => `ok ${v}`, err: (e) => `err ${e}` })).toBe("ok 2");
    expect(match(half(5), { ok: (v) => `ok ${v}`, err: (e) => `err ${e}` })).toBe("err odd");
    expect(unwrapOr(half(5), 0)).toBe(0);
    expect(all([half(2), half(4)])).toEqual(ok([1, 2]));
    expect(all([half(2), half(3), half(5)])).toEqual(err("odd"));
  });

  it("fromThrowable y fromPromise traducen la excepción en el borde", async () => {
    expect(
      fromThrowable(
        () => JSON.parse("{"),
        () => "bad_json" as const,
      ),
    ).toEqual(err("bad_json"));
    expect(
      fromThrowable(
        () => JSON.parse("1"),
        () => "bad_json" as const,
      ),
    ).toEqual(ok(1));
    expect(await fromPromise(Promise.reject(new Error("x")), () => "down" as const)).toEqual(
      err("down"),
    );
    expect(
      await fromPromise(
        async () => 7,
        () => "down" as const,
      ),
    ).toEqual(ok(7));
  });
});
