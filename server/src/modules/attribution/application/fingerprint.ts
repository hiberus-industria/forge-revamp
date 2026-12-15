import { createHash } from "node:crypto";
import type { StoredAttribution, UsageEventId } from "./ports.ts";

/**
 * Huella de la imputación de un conjunto de usos (un día): cambia si entra o sale un uso, si alguno
 * cambia de imputación (`version`) o si se congela. Un uso aún sin imputar cuenta como versión 0.
 * «Horas» la devuelve con el día y confirmar la exige (F034): así nadie confirma lo que no vio.
 */
export const attributionFingerprint = (
  ids: readonly UsageEventId[],
  current: ReadonlyMap<UsageEventId, StoredAttribution>,
): string => {
  const hash = createHash("sha256");
  for (const id of [...ids].sort()) {
    const a = current.get(id);
    hash.update(`${id}:${a?.version ?? 0}:${a?.frozenAt ? 1 : 0};`);
  }
  return hash.digest("hex").slice(0, 16);
};
