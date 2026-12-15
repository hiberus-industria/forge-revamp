import { type AsyncResult, err } from "../../../shared/kernel/index.ts";
import type { ActiveContextError, AttributionCommands, Target } from "../../attribution/index.ts";
import type { PersonId } from "./ports.ts";

export type SetActiveContextError = ActiveContextError | { readonly kind: "unknown_device" };

/**
 * Contexto activo (`forge use`, D5, F070): uno abierto por persona; el nuevo cierra el anterior. Sin
 * `until` dura hasta el final del día en Madrid. Con `deviceId` (lo pone el CLI) solo vale en ese
 * dispositivo, que debe ser de la persona y seguir activo.
 */
export const activeContexts = (deps: {
  attribution: Pick<AttributionCommands, "setActiveContext" | "clearActiveContext">;
  deviceOwned: (personId: PersonId, deviceId: string) => Promise<boolean>;
}) => ({
  async set(
    personId: PersonId,
    target: Target,
    options: { readonly until?: Date; readonly deviceId?: string },
  ): AsyncResult<{ readonly until: Date }, SetActiveContextError> {
    if (options.deviceId && !(await deps.deviceOwned(personId, options.deviceId))) {
      return err({ kind: "unknown_device" });
    }
    return deps.attribution.setActiveContext(personId, target, options);
  },
  clear: (personId: PersonId): Promise<void> => deps.attribution.clearActiveContext(personId),
});

export type ActiveContexts = ReturnType<typeof activeContexts>;
