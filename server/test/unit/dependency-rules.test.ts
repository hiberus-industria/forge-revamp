// Las reglas de dependencia (02-architecture) se comprueban en CI con `pnpm run lint:deps`.
// Este test demuestra que una regla violada hace fallar la comprobación y que src/ las cumple.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const server = resolve(import.meta.dirname, "../..");
const bin = resolve(server, "node_modules/.bin/depcruise");

const cruise = (dir: string): { exitCode: number; rules: string[] } => {
  // Mismo reporter que `pnpm run lint:deps` (el de CI): sale con error si hay violaciones.
  const args = [dir, "--config", ".dependency-cruiser.cjs", "--output-type", "err"];
  try {
    const out = execFileSync(bin, args, {
      cwd: server,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return { exitCode: 0, rules: rulesOf(out) };
  } catch (error) {
    const e = error as { status: number; stdout: string };
    return { exitCode: e.status, rules: rulesOf(e.stdout) };
  }
};

const rulesOf = (output: string): string[] =>
  [...new Set([...output.matchAll(/^\s*error ([a-z-]+):/gm)].map((m) => m[1] ?? ""))].sort();

describe("reglas de dependencia", () => {
  it("una regla violada hace fallar la comprobación", () => {
    const { exitCode, rules } = cruise("test/fixtures/depcruise/src");
    expect(exitCode).not.toBe(0);
    expect(rules).toEqual([
      "core-no-adapters",
      "domain-pure",
      "kernel-pure",
      "module-public-api-only",
      "only-main-composes",
      "shared-no-modules",
    ]);
  });

  it("src/ las cumple", () => {
    expect(cruise("src")).toEqual({ exitCode: 0, rules: [] });
  }, 60_000);
});
