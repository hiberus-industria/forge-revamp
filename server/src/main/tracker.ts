// Gestor de tareas (Redmine) desde la configuración: URL y anillo de claves. Sin alguno de los dos,
// Forge arranca sin Redmine (una imagen nueva arranca con el compose anterior, D126) y lo avisa.
import { metrics } from "@opentelemetry/api";
import type { TrackerKeyStore } from "../modules/identity/index.ts";
import type { InvalidConfig } from "../shared/config/env.ts";
import { type KeyRing, parseKeyRing } from "../shared/crypto/key-ring.ts";
import { err, ok, type Result } from "../shared/kernel/index.ts";
import type { Logger } from "../shared/logging/logger.ts";

const resealed = metrics.getMeter("forge.identity").createCounter("forge.identity.keys.resealed", {
  description: "Claves de Redmine guardadas con otra versión del anillo, por resultado (D219).",
  unit: "{key}",
});

export interface TrackerConfig {
  readonly baseUrl: string;
  readonly ring: KeyRing;
}

export const trackerConfig = (env: {
  FORGE_REDMINE_URL?: string | undefined;
  FORGE_ENCRYPTION_KEYS?: string | undefined;
}): Result<TrackerConfig | null, InvalidConfig> => {
  if (env.FORGE_ENCRYPTION_KEYS === undefined) return ok(null);
  const ring = parseKeyRing(env.FORGE_ENCRYPTION_KEYS);
  if (!ring.ok)
    return err({ kind: "invalid_config", issues: [`FORGE_ENCRYPTION_KEYS: ${ring.error}`] });
  return ok(env.FORGE_REDMINE_URL ? { baseUrl: env.FORGE_REDMINE_URL, ring: ring.value } : null);
};

/**
 * Al arrancar `forge-worker` (D219): pasa a la versión activa las claves guardadas con otra. El log
 * dice cuántas quedan con cada versión: la antigua se retira del anillo cuando ya no sale.
 */
export const resealTrackerKeys = async (
  keys: Pick<TrackerKeyStore, "reseal">,
  logger: Logger,
): Promise<void> => {
  const result = await keys.reseal();
  resealed.add(result.resealed, { "forge.result": "resealed" });
  resealed.add(result.unreadable, { "forge.result": "unreadable" });
  logger.info(result, "redmine keys by encryption version");
};
