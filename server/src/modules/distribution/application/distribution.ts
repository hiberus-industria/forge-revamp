import { createHash, createPublicKey, type KeyObject, verify } from "node:crypto";
import {
  type AsyncResult,
  type Clock,
  err,
  ok,
  type Result,
} from "../../../shared/kernel/index.ts";
import {
  CHECKSUMS_FILE,
  type CliVersion,
  newestFirst,
  parseChecksums,
  parseCliVersion,
  parseReleaseFile,
  type ReleaseFile,
  SIGNATURE_FILE,
} from "../domain/release.ts";
import type { ReleaseCache, ReleaseSource, ReleaseSourceError } from "./ports.ts";

/** Fallos esperados al servir la distribución del CLI. */
export type DistributionError =
  | { readonly kind: "not_found" }
  | { readonly kind: "unavailable"; readonly reason: string }
  /** La release no pasa la verificación (D134): no se cachea ni se sirve. */
  | { readonly kind: "invalid_release"; readonly reason: InvalidReason };

export type InvalidReason = "signature" | "checksum" | "too_large";

export interface CliVersions {
  readonly latest: CliVersion;
  /** Mínima que acepta el servidor: el `minCliVersion` del heartbeat. */
  readonly min: string;
}

export interface ServedFile {
  readonly file: ReleaseFile;
  readonly bytes: Uint8Array;
  /** `hit` = ya estaba verificado en la caché. */
  readonly cache: "hit" | "miss";
}

export interface Distribution {
  /** `GET /v1/cli/versions`: `latest` es la versión más alta con firma válida. */
  versions(): AsyncResult<CliVersions, DistributionError>;
  /** `GET /downloads/<versión>/<nombre>`: solo ficheros verificados (firma y SHA-256). */
  file(version: string, name: string): AsyncResult<ServedFile, DistributionError>;
}

/** Límites de descarga del origen (D134). Los archivos ocupan ~15 MB. */
export const LIMITS = { checksums: 64 * 1024, signature: 1024, archive: 100 * 1024 * 1024 };

export interface DistributionDeps {
  readonly source: ReleaseSource;
  readonly cache: ReleaseCache;
  /** Clave pública ed25519 de las releases (32 bytes en base64, la misma que lleva el CLI, D131). */
  readonly publicKey: string;
  readonly minCliVersion: string;
  readonly clock: Clock;
  /** Vigencia de la lista de versiones (la API de GitHub sin token da 60 peticiones por hora). */
  readonly listTtlMs?: number;
  /** Aviso de una release que no pasa la verificación (log y métrica en el borde). */
  readonly onInvalidRelease?: (version: CliVersion, reason: InvalidReason) => void;
}

interface Verified {
  readonly sums: ReadonlyMap<string, string>;
  readonly checksums: Uint8Array;
  readonly signature: Uint8Array;
}

interface Listing {
  readonly versions: readonly CliVersion[];
  readonly latest: CliVersion | null;
  readonly at: number;
}

/** Clave ed25519 desde sus 32 bytes en base64 (formato de `internal/update` del CLI). */
export const ed25519PublicKey = (b64: string): KeyObject | null => {
  const raw = Buffer.from(b64, "base64");
  if (raw.length !== 32) return null;
  return createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: raw.toString("base64url") },
    format: "jwk",
  });
};

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const fromSource = (e: ReleaseSourceError): DistributionError =>
  e.kind === "too_large" ? { kind: "invalid_release", reason: "too_large" } : e;

export const distribution = (deps: DistributionDeps): Distribution => {
  const key = ed25519PublicKey(deps.publicKey);
  if (!key) throw new Error("distribution: invalid release public key"); // config validada al arrancar
  const ttl = deps.listTtlMs ?? 5 * 60_000;
  const now = (): number => deps.clock.now().getTime();

  const signedBy = (data: Uint8Array, sigB64: Uint8Array): boolean => {
    const sig = Buffer.from(Buffer.from(sigB64).toString("utf8").trim(), "base64");
    return sig.length === 64 && verify(null, data, key, sig);
  };

  // Una sola descarga en curso por clave: peticiones simultáneas comparten el resultado.
  const inflight = new Map<string, Promise<Result<unknown, DistributionError>>>();
  const once = <T>(
    k: string,
    f: () => AsyncResult<T, DistributionError>,
  ): AsyncResult<T, DistributionError> => {
    const running = inflight.get(k) as AsyncResult<T, DistributionError> | undefined;
    if (running) return running;
    const p = f().finally(() => inflight.delete(k));
    inflight.set(k, p);
    return p;
  };

  /** `checksums.txt` con firma válida: de la caché (se vuelve a verificar) o del origen. */
  const verified = (v: CliVersion): AsyncResult<Verified, DistributionError> =>
    once(`sums:${v}`, async () => {
      const [cs, cg] = await Promise.all([
        deps.cache.get(v, CHECKSUMS_FILE),
        deps.cache.get(v, SIGNATURE_FILE),
      ]);
      if (cs && cg && signedBy(cs, cg)) {
        return ok({
          sums: parseChecksums(Buffer.from(cs).toString("utf8")),
          checksums: cs,
          signature: cg,
        });
      }
      const sums = await deps.source.fetchFile(v, CHECKSUMS_FILE, LIMITS.checksums);
      if (!sums.ok) return err(fromSource(sums.error));
      const sig = await deps.source.fetchFile(v, SIGNATURE_FILE, LIMITS.signature);
      if (!sig.ok) {
        // Sin firma no hay release válida (D131).
        if (sig.error.kind === "not_found") return invalid(v, "signature");
        return err(fromSource(sig.error));
      }
      if (!signedBy(sums.value, sig.value)) return invalid(v, "signature");
      await deps.cache.put(v, CHECKSUMS_FILE, sums.value);
      await deps.cache.put(v, SIGNATURE_FILE, sig.value);
      return ok({
        sums: parseChecksums(Buffer.from(sums.value).toString("utf8")),
        checksums: sums.value,
        signature: sig.value,
      });
    });

  const invalid = (v: CliVersion, reason: InvalidReason): Result<never, DistributionError> => {
    deps.onInvalidRelease?.(v, reason);
    return err({ kind: "invalid_release", reason });
  };

  let listing: Listing | null = null;
  /** Con el origen caído se sigue con la última lista conocida y se reintenta en un minuto. */
  const stale = (l: Listing): Listing => {
    listing = { ...l, at: Math.max(l.at, now() - ttl + 60_000) };
    return listing;
  };

  /** Versiones publicadas y la más alta con firma válida; si el origen falla, la última conocida. */
  const refresh = (): AsyncResult<Listing, DistributionError> =>
    once("list", async () => {
      const listed = await deps.source.listVersions();
      if (!listed.ok) return listing ? ok(stale(listing)) : err(fromSource(listed.error));
      const versions = newestFirst(listed.value);
      let latest: CliVersion | null = null;
      for (const v of versions) {
        const r = await verified(v);
        if (r.ok) {
          latest = v;
          break;
        }
        // Una release sin firma válida o sin checksums se salta; un fallo del origen no decide nada.
        if (r.error.kind === "unavailable") return listing ? ok(stale(listing)) : err(r.error);
      }
      listing = { versions, latest, at: now() };
      return ok(listing);
    });

  const current = (): AsyncResult<Listing, DistributionError> =>
    listing && now() - listing.at < ttl ? Promise.resolve(ok(listing)) : refresh();

  return {
    async versions() {
      const l = await current();
      if (!l.ok) return l;
      if (!l.value.latest) return err({ kind: "unavailable", reason: "no signed release" });
      return ok({ latest: l.value.latest, min: deps.minCliVersion });
    },

    async file(rawVersion, name) {
      const v = parseCliVersion(rawVersion);
      const file = v ? parseReleaseFile(v, name) : null;
      if (!v || !file) return err({ kind: "not_found" });
      // Solo versiones publicadas: una petición inventada no llega al origen.
      const l = await current();
      if (!l.ok) return l;
      if (!l.value.versions.includes(v)) return err({ kind: "not_found" });
      const rel = await verified(v);
      if (!rel.ok) return rel;
      if (file.kind === "checksums") return ok({ file, bytes: rel.value.checksums, cache: "hit" });
      if (file.kind === "signature") return ok({ file, bytes: rel.value.signature, cache: "hit" });

      const expected = rel.value.sums.get(file.name);
      if (!expected) return err({ kind: "not_found" });
      const cached = await deps.cache.get(v, file.name);
      if (cached && sha256(cached) === expected) return ok({ file, bytes: cached, cache: "hit" });
      return once(`file:${v}/${file.name}`, async () => {
        const got = await deps.source.fetchFile(v, file.name, LIMITS.archive);
        if (!got.ok) {
          if (got.error.kind === "too_large") return invalid(v, "too_large");
          return err(fromSource(got.error));
        }
        if (sha256(got.value) !== expected) return invalid(v, "checksum");
        await deps.cache.put(v, file.name, got.value);
        return ok({ file, bytes: got.value, cache: "miss" as const });
      });
    },
  };
};
