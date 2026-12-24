import type { AuditRecorder } from "../../../shared/audit/index.ts";
import { type Clock, err, ok, type Result } from "../../../shared/kernel/index.ts";
import {
  type IncomingUsage,
  isBeforeLaunch,
  isFromTheFuture,
  type Outcome,
  type PersonId,
  planIngest,
  type RejectReason,
} from "../domain/usage-event.ts";
import type { DeviceOwnership, UsageRepository } from "./ports.ts";

/** Un elemento del lote: un consumo válido o uno que no pasó la validación del contrato. */
export type BatchItem =
  | { readonly valid: true; readonly usage: IncomingUsage }
  | { readonly valid: false; readonly eventId: string | null; readonly detail: string };

export interface Rejection {
  readonly index: number;
  readonly eventId: string | null;
  readonly reason: RejectReason;
  readonly detail?: string;
}

export interface IngestSummary {
  readonly accepted: number;
  readonly duplicated: number;
  readonly superseded: number;
  readonly rejected: readonly Rejection[];
  /** Resultado de cada elemento del lote, en su orden (para la telemetría). */
  readonly outcomes: readonly Outcome[];
}

/** Algún `deviceId` del lote no es de la persona o está revocado: se rechaza el lote (403). */
export type IngestError = { readonly kind: "device_forbidden" };

export type Ingest = (
  personId: PersonId,
  batch: readonly BatchItem[],
) => Promise<Result<IngestSummary, IngestError>>;

/**
 * Ingesta idempotente de un lote (D56, D114): valida dispositivo, reloj y fecha de lanzamiento,
 * compara con lo guardado y guarda en una transacción. Las sustituciones de medidas quedan en
 * `audit_log` con el antes y el después. Sin imputar ni valorar aquí: los barridos los recogen (D102);
 * `changed` solo los despierta.
 */
export const ingest =
  (deps: {
    usage: UsageRepository;
    devices: DeviceOwnership;
    audit: AuditRecorder;
    clock: Clock;
    /** Fecha de lanzamiento: lo anterior no entra, tampoco si ya estaba guardado (D214). */
    launch: Date | null;
    /** Avisa de que hay consumos nuevos o corregidos (despierta los barridos, deduplicado). */
    changed: () => void;
  }): Ingest =>
  async (personId, batch) => {
    const valid = batch.flatMap((item, index) =>
      item.valid ? [{ index, usage: item.usage }] : [],
    );
    const deviceIds = [...new Set(valid.map((v) => v.usage.identity.deviceId))];
    const owned = await deps.devices.activeIdsOf(personId, deviceIds);
    if (deviceIds.some((id) => !owned.has(id))) return err({ kind: "device_forbidden" });

    const now = deps.clock.now();
    const outcomes: Outcome[] = batch.map(() => ({ kind: "rejected", reason: "invalid" }));
    const admitted = valid.filter(({ index, usage }) => {
      const { occurredAt } = usage.identity;
      if (isFromTheFuture(occurredAt, now)) {
        outcomes[index] = { kind: "rejected", reason: "clock" };
        return false;
      }
      if (isBeforeLaunch(occurredAt, deps.launch)) {
        outcomes[index] = { kind: "rejected", reason: "before_launch" };
        return false;
      }
      return true;
    });

    const incoming = admitted.map((v) => v.usage);
    const stored = await deps.usage.findByEventIds([...new Set(incoming.map((u) => u.eventId))]);
    const plan = planIngest(incoming, stored, personId);
    const { raced } = await deps.usage.save({
      personId,
      ingestedAt: now,
      inserts: plan.inserts,
      replacements: plan.replacements,
    });
    if (plan.inserts.length > raced.size || plan.replacements.length) deps.changed();
    if (plan.replacements.length) {
      await deps.audit.recordAll(
        plan.replacements.map((r) => ({
          actorPersonId: personId,
          action: "usage.replaceMeasures",
          entityType: "usage_event",
          entityId: r.existing.id,
          payload: {
            eventId: r.existing.eventId,
            parserRev: { before: r.existing.parserRev, after: r.parserRev },
            before: r.existing.measures,
            after: r.measures,
          },
        })),
      );
    }

    admitted.forEach(({ index, usage }, i) => {
      const outcome = plan.outcomes[i] as Outcome;
      // Otra petición guardó el mismo consumo a la vez: ya está en el servidor.
      outcomes[index] =
        outcome.kind === "accepted" && raced.has(usage.eventId) ? { kind: "duplicated" } : outcome;
    });

    const counts = { accepted: 0, duplicated: 0, superseded: 0 };
    const rejected: Rejection[] = [];
    outcomes.forEach((outcome, index) => {
      if (outcome.kind !== "rejected") {
        counts[outcome.kind] += 1;
        return;
      }
      const item = batch[index] as BatchItem;
      rejected.push({
        index,
        eventId: item.valid ? item.usage.eventId : item.eventId,
        reason: outcome.reason,
        ...(item.valid ? {} : { detail: item.detail }),
      });
    });
    return ok({ ...counts, rejected, outcomes });
  };
