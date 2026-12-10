// P1.7b: proxy de la GitHub Release del CLI (D134). Nada se cachea ni se sirve sin firma ed25519
// válida y SHA-256 correcto; las peticiones con nombres o versiones inventadas no llegan al origen.
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gitHubCliReleases } from "../../src/integrations/github/cli-releases.ts";
import {
  compareCliVersions,
  parseChecksums,
  parseCliVersion,
  parseReleaseFile,
} from "../../src/modules/distribution/domain/release.ts";
import {
  type CliVersion,
  createDistributionModule,
  diskReleaseCache,
} from "../../src/modules/distribution/index.ts";
import { RELEASE_PUBLIC_KEY } from "../../src/shared/config/env.ts";
import type { Clock } from "../../src/shared/kernel/index.ts";
import { createLogger } from "../../src/shared/logging/logger.ts";
import {
  fakeSource,
  type Keys,
  memoryCache,
  releaseFiles,
  scripts,
  testKeys,
} from "../support/fake-release.ts";

const v = (s: string) => s as CliVersion;

describe("dominio de releases", () => {
  it("versiones X.Y.Z con orden semántico", () => {
    expect(parseCliVersion("1.10.0")).toBe("1.10.0");
    for (const bad of ["v1.0.0", "1.0", "1.0.0-rc1", "../1.0.0", ""]) {
      expect(parseCliVersion(bad)).toBeNull();
    }
    expect(compareCliVersions(v("1.10.0"), v("1.9.9"))).toBeGreaterThan(0);
    expect(compareCliVersions(v("0.2.0"), v("0.10.0"))).toBeLessThan(0);
  });

  it("solo los ficheros con el patrón de la release de esa versión", () => {
    const ver = v("1.2.3");
    expect(parseReleaseFile(ver, "checksums.txt")?.kind).toBe("checksums");
    expect(parseReleaseFile(ver, "checksums.txt.sig")?.kind).toBe("signature");
    expect(parseReleaseFile(ver, "forge_1.2.3_windows_arm64.zip")).toMatchObject({
      kind: "archive",
      os: "windows",
      arch: "arm64",
    });
    for (const bad of [
      "forge_1.2.4_linux_amd64.tar.gz", // otra versión
      "forge_1.2.3_linux_amd64.zip", // zip fuera de Windows
      "forge_1.2.3_windows_amd64.tar.gz",
      "forge_1.2.3_plan9_amd64.tar.gz",
      "forge_1.2.3_linux_386.tar.gz",
      "../checksums.txt",
      "artifacts.json",
    ]) {
      expect(parseReleaseFile(ver, bad), bad).toBeNull();
    }
  });

  it("lee checksums.txt de GoReleaser", () => {
    const sum = "A".repeat(64);
    const sums = parseChecksums(
      `${sum}  forge_1.0.0_linux_amd64.tar.gz\nbasura\n${"b".repeat(64)} *x.zip\n`,
    );
    expect(sums.get("forge_1.0.0_linux_amd64.tar.gz")).toBe("a".repeat(64));
    expect(sums.get("x.zip")).toBe("b".repeat(64));
    expect(sums.size).toBe(2);
  });
});

const setup = (
  releases: Map<string, Map<string, Uint8Array>>,
  keys: Keys,
  opts: { clock?: Clock; cache?: ReturnType<typeof memoryCache> } = {},
) => {
  const src = fakeSource(releases);
  const cache = opts.cache ?? memoryCache();
  const m = createDistributionModule({
    source: src.source,
    cache,
    publicKey: keys.publicKey,
    minCliVersion: "0.3.0",
    scripts,
    clock: opts.clock ?? { now: () => new Date() },
    logger: createLogger("forge-api", "silent"),
  });
  return { ...m, ...src, cache };
};

const bytesOf = (s: string) => new Uint8Array(Buffer.from(s, "utf8"));

describe("distribución del CLI", () => {
  const keys = testKeys();

  it("latest es la versión más alta con firma válida; min es el minCliVersion", async () => {
    const other = testKeys();
    const releases = new Map([
      ["0.9.0", releaseFiles("0.9.0", keys)],
      ["0.10.0", releaseFiles("0.10.0", keys)],
      ["0.11.0", releaseFiles("0.11.0", other)], // firmada con otra clave
      ["0.12.0", releaseFiles("0.12.0", keys)],
    ]);
    releases.get("0.12.0")?.delete("checksums.txt.sig"); // sin firma
    const d = setup(releases, keys);
    expect(await d.distribution.versions()).toEqual({
      ok: true,
      value: { latest: "0.10.0", min: "0.3.0" },
    });
    // Ni la firmada con otra clave ni la que no tiene firma se sirven.
    expect(await d.distribution.file("0.11.0", "checksums.txt")).toMatchObject({
      ok: false,
      error: { kind: "invalid_release", reason: "signature" },
    });
    expect(d.cache.files.has("0.11.0/checksums.txt")).toBe(false);
  });

  it("sirve un archivo verificado y lo cachea; la segunda vez no va al origen", async () => {
    const d = setup(new Map([["1.0.0", releaseFiles("1.0.0", keys)]]), keys);
    const name = "forge_1.0.0_linux_amd64.tar.gz";
    const first = await d.distribution.file("1.0.0", name);
    expect(first).toMatchObject({ ok: true, value: { cache: "miss" } });
    const fetched = d.calls.files.length;
    const second = await d.distribution.file("1.0.0", name);
    expect(second).toMatchObject({ ok: true, value: { cache: "hit" } });
    expect(d.calls.files.length).toBe(fetched);
    expect(Buffer.from(second.ok ? second.value.bytes : []).toString()).toBe(
      "binary 1.0.0 linux amd64",
    );
  });

  it("un archivo que no coincide con su SHA-256 no se sirve ni se cachea", async () => {
    const files = releaseFiles("1.0.0", keys);
    files.set("forge_1.0.0_darwin_arm64.tar.gz", bytesOf("manipulado"));
    const d = setup(new Map([["1.0.0", files]]), keys);
    expect(await d.distribution.file("1.0.0", "forge_1.0.0_darwin_arm64.tar.gz")).toMatchObject({
      ok: false,
      error: { kind: "invalid_release", reason: "checksum" },
    });
    expect(d.cache.files.has("1.0.0/forge_1.0.0_darwin_arm64.tar.gz")).toBe(false);
  });

  it("una copia alterada en la caché se descarta y se vuelve a descargar", async () => {
    const cache = memoryCache();
    const d = setup(new Map([["1.0.0", releaseFiles("1.0.0", keys)]]), keys, { cache });
    const name = "forge_1.0.0_windows_amd64.zip";
    await d.distribution.file("1.0.0", name);
    cache.files.set(`1.0.0/${name}`, bytesOf("alterado"));
    const r = await d.distribution.file("1.0.0", name);
    expect(r).toMatchObject({ ok: true, value: { cache: "miss" } });
    expect(Buffer.from(cache.files.get(`1.0.0/${name}`) ?? []).toString()).toBe(
      "binary 1.0.0 windows amd64",
    );
  });

  it("nombres y versiones inventados no llegan al origen", async () => {
    const d = setup(new Map([["1.0.0", releaseFiles("1.0.0", keys)]]), keys);
    await d.distribution.versions();
    const before = d.calls.files.length;
    for (const [ver, name] of [
      ["2.0.0", "checksums.txt"], // no publicada
      ["1.0.0", "forge_2.0.0_linux_amd64.tar.gz"],
      ["1.0.0", "..%2Fsecret"],
      ["../1.0.0", "checksums.txt"],
      ["1.0.0", "install.sh"],
    ] as const) {
      expect(await d.distribution.file(ver, name), `${ver}/${name}`).toMatchObject({
        ok: false,
        error: { kind: "not_found" },
      });
    }
    expect(d.calls.files.length).toBe(before);
  });

  it("peticiones simultáneas del mismo archivo comparten una descarga", async () => {
    const d = setup(new Map([["1.0.0", releaseFiles("1.0.0", keys)]]), keys);
    const name = "forge_1.0.0_linux_arm64.tar.gz";
    const all = await Promise.all([1, 2, 3, 4].map(() => d.distribution.file("1.0.0", name)));
    expect(all.every((r) => r.ok)).toBe(true);
    expect(d.calls.files.filter((f) => f.endsWith(name))).toHaveLength(1);
  });

  it("con el origen caído sigue con la última lista conocida; sin ninguna, no disponible", async () => {
    let now = Date.parse("2026-12-10T10:00:00Z");
    const clock = { now: () => new Date(now) };
    const d = setup(new Map([["1.0.0", releaseFiles("1.0.0", keys)]]), keys, { clock });
    d.setDown(true);
    expect(await d.distribution.versions()).toMatchObject({
      ok: false,
      error: { kind: "unavailable" },
    });
    d.setDown(false);
    expect(await d.distribution.versions()).toMatchObject({ ok: true, value: { latest: "1.0.0" } });
    now += 10 * 60_000; // lista caducada
    d.setDown(true);
    expect(await d.distribution.versions()).toMatchObject({ ok: true, value: { latest: "1.0.0" } });
    const lists = d.calls.list;
    await d.distribution.versions(); // reintento en un minuto, no en cada petición
    expect(d.calls.list).toBe(lists);
  });
});

describe("rutas públicas", () => {
  const keys = testKeys();
  const app = () => setup(new Map([["1.0.0", releaseFiles("1.0.0", keys)]]), keys).routes;

  it("instaladores como texto, sin autenticación", async () => {
    const res = await app().request("/install.sh");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await res.text()).toBe(scripts.sh);
    expect((await app().request("/install.ps1")).status).toBe(200);
  });

  it("GET /v1/cli/versions y /downloads con sus tipos y caché HTTP", async () => {
    const a = app();
    expect(await (await a.request("/v1/cli/versions")).json()).toEqual({
      latest: "1.0.0",
      min: "0.3.0",
    });
    const zip = await a.request("/downloads/1.0.0/forge_1.0.0_windows_amd64.zip");
    expect(zip.status).toBe(200);
    expect(zip.headers.get("content-type")).toBe("application/zip");
    expect(zip.headers.get("cache-control")).toContain("immutable");
    const sums = await a.request("/downloads/1.0.0/checksums.txt");
    expect(await sums.text()).toContain("forge_1.0.0_linux_amd64.tar.gz");
    const missing = await a.request("/downloads/1.0.0/nada.txt");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-type")).toBe("application/problem+json");
  });

  it("release no válida → 502; origen caído → 503", async () => {
    const files = releaseFiles("1.0.0", keys);
    files.set("forge_1.0.0_linux_amd64.tar.gz", bytesOf("x"));
    const d = setup(new Map([["1.0.0", files]]), keys);
    expect((await d.routes.request("/downloads/1.0.0/forge_1.0.0_linux_amd64.tar.gz")).status).toBe(
      502,
    );
    const down = setup(new Map(), keys);
    down.setDown(true);
    expect((await down.routes.request("/v1/cli/versions")).status).toBe(503);
  });
});

describe("caché en disco", () => {
  it("guarda y lee por versión y nombre", async () => {
    const dir = await mkdtemp(join(tmpdir(), "forge-cache-"));
    const cache = diskReleaseCache(dir);
    expect(await cache.get(v("1.0.0"), "checksums.txt")).toBeNull();
    await cache.put(v("1.0.0"), "checksums.txt", bytesOf("hola"));
    expect(Buffer.from((await cache.get(v("1.0.0"), "checksums.txt")) ?? []).toString()).toBe(
      "hola",
    );
    expect(await readFile(join(dir, "1.0.0", "checksums.txt"), "utf8")).toBe("hola");
    await writeFile(join(dir, "1.0.0", "checksums.txt"), "otra");
    expect(Buffer.from((await cache.get(v("1.0.0"), "checksums.txt")) ?? []).toString()).toBe(
      "otra",
    );
  });
});

describe("ACL de GitHub Releases", () => {
  const response = (body: string | null, init: ResponseInit = {}) => new Response(body, init);

  it("lista solo las releases cli-v* publicadas", async () => {
    const urls: string[] = [];
    const source = gitHubCliReleases({
      repository: "hiberus-industria/forge-revamp",
      fetch: async (url) => {
        urls.push(String(url));
        return response(
          JSON.stringify([
            { tag_name: "cli-v1.2.0", draft: false, prerelease: false },
            { tag_name: "cli-v1.3.0", draft: true, prerelease: false },
            { tag_name: "cli-v1.4.0-rc1", draft: false, prerelease: true },
            { tag_name: "server-v0.4.0", draft: false, prerelease: false },
            { tag_name: "cli-v1.1.0", draft: false, prerelease: false, extra: 1 },
          ]),
        );
      },
    });
    expect(await source.listVersions()).toEqual({ ok: true, value: ["1.2.0", "1.1.0"] });
    expect(urls).toEqual([
      "https://api.github.com/repos/hiberus-industria/forge-revamp/releases?per_page=100",
    ]);
  });

  it("descarga de la release del tag con límite de tamaño; 404 → not_found", async () => {
    const urls: string[] = [];
    const source = gitHubCliReleases({
      repository: "o/r",
      fetch: async (url) => {
        urls.push(String(url));
        if (String(url).endsWith("missing.zip")) return response("no", { status: 404 });
        return response("x".repeat(100));
      },
    });
    expect(await source.fetchFile(v("1.0.0"), "a.zip", 1000)).toMatchObject({ ok: true });
    expect(urls[0]).toBe("https://github.com/o/r/releases/download/cli-v1.0.0/a.zip");
    expect(await source.fetchFile(v("1.0.0"), "a.zip", 10)).toMatchObject({
      ok: false,
      error: { kind: "too_large" },
    });
    expect(await source.fetchFile(v("1.0.0"), "missing.zip", 10)).toMatchObject({
      ok: false,
      error: { kind: "not_found" },
    });
  });

  it("errores de red y respuestas inesperadas → unavailable, sin lanzar", async () => {
    const failing = gitHubCliReleases({
      repository: "o/r",
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    expect(await failing.listVersions()).toMatchObject({
      ok: false,
      error: { kind: "unavailable" },
    });
    const weird = gitHubCliReleases({ repository: "o/r", fetch: async () => response('{"a":1}') });
    expect(await weird.listVersions()).toMatchObject({ ok: false, error: { kind: "unavailable" } });
    const limited = gitHubCliReleases({
      repository: "o/r",
      fetch: async () => response("{}", { status: 403 }),
    });
    expect(await limited.listVersions()).toMatchObject({
      ok: false,
      error: { kind: "unavailable" },
    });
  });
});

describe("clave pública de las releases", () => {
  it("el AppHost da al servidor la misma clave que lleva el CLI (D131, D134)", async () => {
    const repo = join(import.meta.dirname, "../../..");
    const goKey = /publicKeyB64 = "([^"]+)"/.exec(
      await readFile(join(repo, "cli/internal/update/key.go"), "utf8"),
    )?.[1];
    const apphostKey = /RELEASE_PUBLIC_KEY = "([^"]+)"/.exec(
      await readFile(join(repo, "apphost/apphost.mts"), "utf8"),
    )?.[1];
    expect(goKey).toBeTruthy();
    expect(apphostKey).toBe(goKey);
    expect(RELEASE_PUBLIC_KEY).toBe(goKey);
  });
});
