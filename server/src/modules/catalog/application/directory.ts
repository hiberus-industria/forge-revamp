import type { Day } from "../../../shared/kernel/index.ts";
import type { ChargeCodeError, ChargeCodeId } from "../domain/charge-code.ts";
import type { WorkItemId } from "../domain/work-item.ts";

/** Una tarea del gestor tal como la ve «Horas»: su número, nombre, proyecto y cliente. */
export interface ChargeCodeLabel {
  readonly id: ChargeCodeId;
  /** Número de la tarea en el gestor (`4902`); nulo si aún no tiene vínculo. */
  readonly number: string | null;
  readonly name: string;
  readonly projectName: string;
  readonly clientName: string;
  /** Admite imputación: abierta, no borrada y con el proyecto sin archivar (D119, D147). */
  readonly usable: boolean;
}

/** Una issue tal como la ve «Horas»: repositorio, número, título y su tarea (campo «Redmine», D67). */
export interface WorkItemLabel {
  readonly id: WorkItemId;
  readonly repository: string;
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly chargeCodeId: ChargeCodeId | null;
  readonly chargeCodeError: ChargeCodeError | null;
}

/**
 * Lo que «Horas» lee del catálogo (timesheets → catalog, 03): etiquetas de lo que sale en el día,
 * el selector de «Asignar» y las horas que la persona ya tiene en el gestor.
 */
export interface CatalogDirectory {
  chargeCodeLabels(
    ids: readonly ChargeCodeId[],
  ): Promise<ReadonlyMap<ChargeCodeId, ChargeCodeLabel>>;
  workItemLabels(ids: readonly WorkItemId[]): Promise<ReadonlyMap<WorkItemId, WorkItemLabel>>;
  /**
   * Búsqueda del selector por número o texto: tareas que admiten imputación de los proyectos de la
   * persona e issues de GitHub (las abiertas primero).
   */
  searchTargets(
    personId: string,
    query: string,
    limit: number,
  ): Promise<{ chargeCodes: ChargeCodeLabel[]; workItems: WorkItemLabel[] }>;
  /** Tareas abiertas asignadas a la persona en el gestor, en sus proyectos. */
  assignedChargeCodes(personId: string, limit: number): Promise<ChargeCodeLabel[]>;
  /**
   * Horas de la persona en el gestor ese día, de todos sus proyectos del catálogo (D52), sin las
   * entradas `exclude` (las de Forge, que ya son las líneas de «Horas», F039).
   */
  trackerHours(personId: string, day: Day, exclude?: readonly string[]): Promise<number>;
}
