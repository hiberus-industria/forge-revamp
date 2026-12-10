// Releases falsas del CLI para los tests de distribución: firmadas con una clave ed25519 de
// prueba, con la forma de GoReleaser (forge_<v>_<os>_<arch>.tar.gz / .zip y checksums.txt).
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  type CliVersion,
  createDistributionModule,
  type DistributionModule,
  type ReleaseCache,
  type ReleaseSource,
} from "../../src/modules/distribution/index.ts";
import { err, ok, systemClock } from "../../src/shared/kernel/index.ts";
import { createLogger } from "../../src/shared/logging/logger.ts";

export const testKeys = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const x = publicKey.export({ format: "jwk" }).x ?? "";
  return {
    publicKey: Buffer.from(x, "base64url").toString("base64"),
    sign: (data: Uint8Array) => `${sign(null, data, privateKey).toString("base64")}\n`,
  };
};

export type Keys = ReturnType<typeof testKeys>;

const text = (s: string) => new Uint8Array(Buffer.from(s, "utf8"));

/** Ficheros de una versión: un archivo por plataforma, checksums.txt y su firma. */
export const releaseFiles = (version: string, keys: Keys): Map<string, Uint8Array> => {
  const files = new Map<string, Uint8Array>();
  for (const [os, ext] of [
    ["linux", "tar.gz"],
    ["darwin", "tar.gz"],
    ["windows", "zip"],
  ] as const) {
    for (const arch of ["amd64", "arm64"]) {
      files.set(`forge_${version}_${os}_${arch}.${ext}`, text(`binary ${version} ${os} ${arch}`));
    }
  }
  const sums = [...files]
    .map(([name, bytes]) => `${createHash("sha256").update(bytes).digest("hex")}  ${name}`)
    .join("\n");
  files.set("checksums.txt", text(`${sums}\n`));
  files.set("checksums.txt.sig", text(keys.sign(text(`${sums}\n`))));
  return files;
};

/** Origen falso: cuenta las llamadas y permite simular caídas. */
export const fakeSource = (releases: Map<string, Map<string, Uint8Array>>) => {
  const calls = { list: 0, files: [] as string[] };
  let down = false;
  const source: ReleaseSource = {
    async listVersions() {
      calls.list += 1;
      if (down) return err({ kind: "unavailable", reason: "down" });
      return ok([...releases.keys()] as CliVersion[]);
    },
    async fetchFile(version, name, maxBytes) {
      calls.files.push(`${version}/${name}`);
      if (down) return err({ kind: "unavailable", reason: "down" });
      const bytes = releases.get(version)?.get(name);
      if (!bytes) return err({ kind: "not_found" });
      if (bytes.byteLength > maxBytes) return err({ kind: "too_large", limit: maxBytes });
      return ok(bytes);
    },
  };
  return { source, calls, setDown: (v: boolean) => (down = v) };
};

export const memoryCache = (): ReleaseCache & { files: Map<string, Uint8Array> } => {
  const files = new Map<string, Uint8Array>();
  return {
    files,
    async get(v, name) {
      return files.get(`${v}/${name}`) ?? null;
    },
    async put(v, name, bytes) {
      files.set(`${v}/${name}`, bytes);
    },
  };
};

export const scripts = { sh: "#!/usr/bin/env bash\necho forge\n", ps1: "Write-Host forge\n" };

/** Módulo de distribución sin releases (tests de otras rutas). */
export const emptyDistributionModule = (): DistributionModule =>
  createDistributionModule({
    source: fakeSource(new Map()).source,
    cache: memoryCache(),
    publicKey: testKeys().publicKey,
    minCliVersion: "0.0.0",
    scripts,
    clock: systemClock,
    logger: createLogger("forge-api", "silent"),
  });
