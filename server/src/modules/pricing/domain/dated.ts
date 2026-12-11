import type { Day } from "../../../shared/kernel/index.ts";

/** Algo que vale desde un día (precio, precio por crédito): la versión vigente es la última que empezó. */
export interface Dated {
  readonly validFrom: Day;
}

/** Versión vigente el día `day`: la de `validFrom` más reciente que no pasa de `day`; `null` si no hay. */
export const versionAt = <T extends Dated>(versions: readonly T[], day: Day): T | null => {
  let found: T | null = null;
  for (const v of versions) {
    if (v.validFrom <= day && (found === null || v.validFrom > found.validFrom)) found = v;
  }
  return found;
};
