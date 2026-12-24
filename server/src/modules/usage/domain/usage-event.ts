import type { Id } from "../../../shared/kernel/index.ts";

export type DeviceId = Id<"Device">;
export type PersonId = Id<"Person">;

/** Medidas de un consumo: lo único que un `parserRev` mayor puede sustituir (D56, D114). */
export interface Measures {
  readonly modelRaw: string;
  readonly tokens: {
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite5m: number;
    readonly cacheWrite1h: number;
    readonly reasoning: number;
  };
  readonly reportedCostUsd: number | null;
  readonly reportedCredits: number | null;
  readonly speed: "standard" | "fast";
  readonly durationMs: number | null;
  readonly initiator: "agent" | "subagent" | "compaction" | null;
  readonly effort: "low" | "medium" | "high" | "max" | null;
  readonly contextLimit: number | null;
  readonly estimated: boolean;
}

/**
 * Lo que identifica un consumo y no cambia nunca (D114): corregirlo exige otro `eventId`.
 * `occurredAt` arrastra el periodo. El `deviceId` es el de la primera vez que llegó.
 */
export interface Identity {
  readonly occurredAt: Date;
  readonly deviceId: DeviceId;
  readonly toolKind: string;
  readonly session: { readonly externalId: string; readonly parentExternalId: string | null };
  readonly context: {
    readonly repo: string | null;
    readonly branch: string | null;
    readonly path: string | null;
    readonly pathKind: "posix" | "windows" | "wsl" | null;
  };
  readonly providerRaw: string;
}

/** Un consumo recibido, ya validado contra el contrato y traducido al dominio. */
export interface IncomingUsage {
  readonly eventId: string;
  readonly parserRev: number;
  readonly toolVersion: string | null;
  readonly identity: Identity;
  readonly measures: Measures;
}

/** Un consumo ya guardado, tal como lo necesita la ingesta para decidir. */
export interface StoredUsage {
  readonly id: Id<"UsageEvent">;
  readonly eventId: string;
  readonly personId: PersonId;
  readonly parserRev: number;
  readonly identity: Identity;
  readonly measures: Measures;
}

/** Motivos de rechazo de la ingesta: lista cerrada (D114). */
export type RejectReason = "invalid" | "conflict" | "immutable_changed" | "clock" | "before_launch";

/** El servidor rechaza todo evento más de 1 h por delante de su reloj (D114). */
export const MAX_CLOCK_AHEAD_MS = 60 * 60 * 1000;

export const isFromTheFuture = (occurredAt: Date, now: Date): boolean =>
  occurredAt.getTime() - now.getTime() > MAX_CLOCK_AHEAD_MS;

/**
 * El uso es de un día anterior al del lanzamiento (D214). `launch` es el comienzo de ese día en
 * Madrid, así que uno del propio día entra. Sin fecha, no hay corte.
 */
export const isBeforeLaunch = (occurredAt: Date, launch: Date | null): boolean =>
  launch !== null && occurredAt.getTime() < launch.getTime();

/**
 * El `deviceId` no se compara: quien dio de alta otra vez su equipo tiene otro, y el uso conserva
 * el primero (D114).
 */
const sameIdentity = (a: Identity, b: Identity): boolean =>
  a.occurredAt.getTime() === b.occurredAt.getTime() &&
  a.toolKind === b.toolKind &&
  a.session.externalId === b.session.externalId &&
  a.session.parentExternalId === b.session.parentExternalId &&
  a.context.repo === b.context.repo &&
  a.context.branch === b.context.branch &&
  a.context.path === b.context.path &&
  a.context.pathKind === b.context.pathKind &&
  a.providerRaw === b.providerRaw;

/** Qué pasa con un `eventId` que ya existe (D114). */
export type Reingest =
  | { readonly kind: "duplicated" }
  | { readonly kind: "superseded" }
  | { readonly kind: "rejected"; readonly reason: "conflict" | "immutable_changed" };

export const classifyReingest = (
  existing: {
    readonly personId: PersonId;
    readonly parserRev: number;
    readonly identity: Identity;
  },
  incoming: IncomingUsage,
  personId: PersonId,
): Reingest => {
  if (existing.personId !== personId) return { kind: "rejected", reason: "conflict" };
  if (incoming.parserRev <= existing.parserRev) return { kind: "duplicated" };
  if (!sameIdentity(existing.identity, incoming.identity)) {
    return { kind: "rejected", reason: "immutable_changed" };
  }
  return { kind: "superseded" };
};

/** Resultado de un evento del lote, por su posición. */
export type Outcome =
  | { readonly kind: "accepted" | "duplicated" | "superseded" }
  | { readonly kind: "rejected"; readonly reason: RejectReason };

/** Sustitución de medidas de un consumo guardado (D56). */
export interface MeasuresReplacement {
  readonly existing: StoredUsage;
  readonly parserRev: number;
  readonly measures: Measures;
}

export interface IngestPlan {
  /** Una entrada por evento recibido (solo los válidos, en hora y desde el lanzamiento), en el orden del lote. */
  readonly outcomes: readonly Outcome[];
  /** Consumos nuevos, con las medidas de la última revisión vista en el lote. */
  readonly inserts: readonly IncomingUsage[];
  readonly replacements: readonly MeasuresReplacement[];
}

/**
 * Decide qué hacer con cada evento del lote frente a lo ya guardado (D56, D114). Un `eventId`
 * repetido dentro del lote se compara con su aparición anterior, como si llegara en otro lote.
 */
export const planIngest = (
  incoming: readonly IncomingUsage[],
  stored: ReadonlyMap<string, StoredUsage>,
  personId: PersonId,
): IngestPlan => {
  const outcomes: Outcome[] = [];
  const inserts = new Map<string, IncomingUsage>();
  const replacements = new Map<string, MeasuresReplacement>();

  for (const event of incoming) {
    const fresh = inserts.get(event.eventId);
    const saved = stored.get(event.eventId);
    if (fresh) {
      const decision = classifyReingest({ ...fresh, personId }, event, personId);
      if (decision.kind === "superseded") {
        const { deviceId } = fresh.identity;
        inserts.set(event.eventId, { ...event, identity: { ...event.identity, deviceId } });
      }
      outcomes.push(decision.kind === "rejected" ? decision : { kind: decision.kind });
      continue;
    }
    if (!saved) {
      inserts.set(event.eventId, event);
      outcomes.push({ kind: "accepted" });
      continue;
    }
    const current = replacements.get(event.eventId);
    const decision = classifyReingest(
      current ? { ...saved, parserRev: current.parserRev } : saved,
      event,
      personId,
    );
    if (decision.kind === "superseded") {
      replacements.set(event.eventId, {
        existing: saved,
        parserRev: event.parserRev,
        measures: event.measures,
      });
    }
    outcomes.push(decision.kind === "rejected" ? decision : { kind: decision.kind });
  }
  return { outcomes, inserts: [...inserts.values()], replacements: [...replacements.values()] };
};
