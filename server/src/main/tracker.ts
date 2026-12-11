// Gestor de tareas (Redmine) desde la configuración: URL y anillo de claves. Sin alguno de los dos,
// Forge arranca sin Redmine (una imagen nueva arranca con el compose anterior, D126) y lo avisa.

import type { InvalidConfig } from "../shared/config/env.ts";
import { type KeyRing, parseKeyRing } from "../shared/crypto/key-ring.ts";
import { err, ok, type Result } from "../shared/kernel/index.ts";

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
