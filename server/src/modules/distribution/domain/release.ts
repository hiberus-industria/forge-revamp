// Releases del CLI (D131, D134): versiones, ficheros publicados y checksums. Reglas puras.

/** Versión del CLI `X.Y.Z`, sin «v» (la de `-X main.version` y la de `/downloads/<versión>/`). */
export type CliVersion = string & { readonly __brand: "CliVersion" };

const VERSION = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/;

export const parseCliVersion = (raw: string): CliVersion | null =>
  VERSION.test(raw) ? (raw as CliVersion) : null;

const parts = (v: CliVersion): [number, number, number] => {
  const [a, b, c] = v.split(".").map(Number);
  return [a ?? 0, b ?? 0, c ?? 0];
};

/** Orden semántico: negativo si `a < b`. */
export const compareCliVersions = (a: CliVersion, b: CliVersion): number => {
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
};

/** De mayor a menor, sin repetidos. */
export const newestFirst = (versions: readonly CliVersion[]): CliVersion[] =>
  [...new Set(versions)].sort((a, b) => compareCliVersions(b, a));

/** Ficheros de una versión (08 § Actualización): checksums, su firma y un archivo por plataforma. */
export const CHECKSUMS_FILE = "checksums.txt";
export const SIGNATURE_FILE = "checksums.txt.sig";

export const PLATFORMS = {
  linux: ["amd64", "arm64"],
  darwin: ["amd64", "arm64"],
  windows: ["amd64", "arm64"],
} as const;
export type Os = keyof typeof PLATFORMS;
export type Arch = (typeof PLATFORMS)[Os][number];

export type ReleaseFile =
  | { readonly kind: "checksums"; readonly name: typeof CHECKSUMS_FILE }
  | { readonly kind: "signature"; readonly name: typeof SIGNATURE_FILE }
  | { readonly kind: "archive"; readonly name: string; readonly os: Os; readonly arch: Arch };

const ARCHIVE = /^forge_(\d+\.\d+\.\d+)_([a-z]+)_([a-z0-9]+)\.(tar\.gz|zip)$/;

/**
 * Interpreta el nombre pedido en `/downloads/<versión>/<nombre>` con un patrón fijo (contra SSRF,
 * D134): solo los ficheros que publica la release de esa misma versión. `null` = no existe.
 */
export const parseReleaseFile = (version: CliVersion, name: string): ReleaseFile | null => {
  if (name === CHECKSUMS_FILE) return { kind: "checksums", name };
  if (name === SIGNATURE_FILE) return { kind: "signature", name };
  const m = ARCHIVE.exec(name);
  if (!m || m[1] !== version) return null;
  const os = m[2] as Os;
  const arch = m[3] as Arch;
  const archs: readonly string[] | undefined = PLATFORMS[os];
  if (!archs?.includes(arch)) return null;
  if ((m[4] === "zip") !== (os === "windows")) return null;
  return { kind: "archive", name, os, arch };
};

/** SHA-256 (hex en minúsculas) de cada fichero de `checksums.txt` (`<sha256>  <nombre>`). */
export const parseChecksums = (text: string): ReadonlyMap<string, string> => {
  const sums = new Map<string, string>();
  for (const line of text.split("\n")) {
    const fields = line.trim().split(/\s+/);
    const [sum, file] = fields;
    if (fields.length !== 2 || !sum || !file || !/^[0-9a-fA-F]{64}$/.test(sum)) continue;
    sums.set(file.replace(/^\*/, ""), sum.toLowerCase());
  }
  return sums;
};
