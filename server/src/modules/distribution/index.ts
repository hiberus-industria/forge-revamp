// API pública del módulo distribution: releases del CLI e instaladores (D131, D134).
import { metrics } from "@opentelemetry/api";
import type { Clock } from "../../shared/kernel/index.ts";
import type { Logger } from "../../shared/logging/logger.ts";
import { distributionRoutes, type InstallScripts } from "./adapters/in/http.ts";
import { diskReleaseCache } from "./adapters/out/disk-release-cache.ts";
import { type Distribution, distribution } from "./application/distribution.ts";
import type { ReleaseCache, ReleaseSource } from "./application/ports.ts";

export type { InstallScripts } from "./adapters/in/http.ts";
export { diskReleaseCache } from "./adapters/out/disk-release-cache.ts";
export {
  type CliVersions,
  type Distribution,
  type DistributionError,
  ed25519PublicKey,
} from "./application/distribution.ts";
export type { ReleaseCache, ReleaseSource, ReleaseSourceError } from "./application/ports.ts";
export { type CliVersion, parseCliVersion } from "./domain/release.ts";

export interface DistributionModule {
  readonly distribution: Distribution;
  /** `/install.sh`, `/install.ps1`, `/downloads/*` y `/v1/cli/versions`; públicas. */
  readonly routes: ReturnType<typeof distributionRoutes>;
}

const invalidReleases = metrics
  .getMeter("forge.distribution")
  .createCounter("forge.cli.invalid_releases", {
    description: "Releases del CLI que no pasan la verificación de firma o SHA-256 (D134).",
    unit: "{release}",
  });

export const createDistributionModule = (deps: {
  source: ReleaseSource;
  /** Carpeta de la caché en disco (o una caché ya construida, en los tests). */
  cache: string | ReleaseCache;
  publicKey: string;
  minCliVersion: string;
  scripts: InstallScripts;
  clock: Clock;
  logger: Logger;
  listTtlMs?: number;
}): DistributionModule => {
  const d = distribution({
    source: deps.source,
    cache: typeof deps.cache === "string" ? diskReleaseCache(deps.cache) : deps.cache,
    publicKey: deps.publicKey,
    minCliVersion: deps.minCliVersion,
    clock: deps.clock,
    ...(deps.listTtlMs ? { listTtlMs: deps.listTtlMs } : {}),
    onInvalidRelease: (version, reason) => {
      invalidReleases.add(1, { "forge.release.reason": reason });
      deps.logger.warn({ version, reason }, "CLI release failed verification: not served");
    },
  });
  return {
    distribution: d,
    routes: distributionRoutes({ distribution: d, scripts: deps.scripts }),
  };
};
