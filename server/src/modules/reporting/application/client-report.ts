// Informe de cliente (D49, D69, D103, D195): `GET /v1/reports/clients/{id}?period`. Un mes cerrado
// se lee de sus snapshots (con los ajustes que publicó); uno abierto es un borrador de lo vivo.
import { type AsyncResult, err, ok, type Period } from "../../../shared/kernel/index.ts";
import {
  buildClientReport,
  type ClientReport,
  type ReportAdjustmentRow,
  type ReportCostRow,
  type ReportHoursRow,
  type ReportNames,
} from "../domain/client-report.ts";

export type ReportPeriodState =
  | { readonly status: "open" }
  | { readonly status: "closed"; readonly version: number; readonly closedAt: Date | null };

export interface ClientReportRepository {
  clientName(clientId: string): Promise<string | null>;
  periodState(period: Period): Promise<ReportPeriodState>;
  snapshotCosts(clientId: string, period: Period, version: number): Promise<ReportCostRow[]>;
  liveCosts(clientId: string, period: Period): Promise<ReportCostRow[]>;
  snapshotAdjustments(
    clientId: string,
    period: Period,
    version: number,
  ): Promise<ReportAdjustmentRow[]>;
  snapshotHours(clientId: string, period: Period, version: number): Promise<ReportHoursRow[]>;
  liveHours(clientId: string, period: Period): Promise<ReportHoursRow[]>;
  names(ids: {
    readonly projects: readonly string[];
    readonly chargeCodes: readonly string[];
    readonly workItems: readonly string[];
    readonly models: readonly string[];
  }): Promise<ReportNames>;
}

export interface ClientReportDocument extends ClientReport {
  readonly client: { readonly id: string; readonly name: string };
  readonly period: Period;
  /** `closed`: cifras definitivas; `open`: borrador (D49). */
  readonly state: ReportPeriodState;
}

export type ClientReportError = { readonly kind: "not_found" };

export type GetClientReport = (
  clientId: string,
  period: Period,
) => AsyncResult<ClientReportDocument, ClientReportError>;

export const getClientReport =
  (repository: ClientReportRepository): GetClientReport =>
  async (clientId, period) => {
    const name = await repository.clientName(clientId);
    if (name === null) return err({ kind: "not_found" });
    const state = await repository.periodState(period);
    const [costs, hours, adjustments] =
      state.status === "closed"
        ? await Promise.all([
            repository.snapshotCosts(clientId, period, state.version),
            repository.snapshotHours(clientId, period, state.version),
            repository.snapshotAdjustments(clientId, period, state.version),
          ])
        : await Promise.all([
            repository.liveCosts(clientId, period),
            repository.liveHours(clientId, period),
            Promise.resolve([] as ReportAdjustmentRow[]),
          ]);
    const present = <T>(xs: readonly (T | null)[]): T[] => xs.filter((x): x is T => x !== null);
    const names = await repository.names({
      projects: [
        ...costs.map((c) => c.projectId),
        ...hours.map((h) => h.projectId),
        ...adjustments.map((a) => a.projectId),
      ],
      chargeCodes: present([
        ...costs.map((c) => c.chargeCodeId),
        ...hours.map((h) => h.chargeCodeId),
      ]),
      workItems: present(costs.map((c) => c.workItemId)),
      models: present(costs.map((c) => c.modelId)),
    });
    return ok({
      client: { id: clientId, name },
      period,
      state,
      ...buildClientReport({ costs, hours, adjustments, names }),
    });
  };
