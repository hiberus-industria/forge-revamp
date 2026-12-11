import type { Period } from "../../../shared/kernel/index.ts";

export type PeriodStatus = "open" | "closed";

/** Un mes sin fila está abierto (D115): solo se guardan los que se han cerrado alguna vez. */
export const isClosedIn = (closed: ReadonlySet<Period>, period: Period): boolean =>
  closed.has(period);
