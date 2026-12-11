import type { Me, MenuCounters } from "../api/client.ts";

/**
 * Navegación de D95 (09 § Navegación, DESIGN.md › Layout): cuatro grupos por propósito, los
 * contadores de lo pendiente a lápiz rojo y, sin rol de manager, Gestión solo con Proyectos.
 */
export interface NavItem {
  readonly to: string;
  readonly label: string;
  /** Texto del contador (`1 día`, `4`); `null` si no hay nada pendiente. */
  readonly count: string | null;
  /** Rutas de detalle que marcan esta sección (la ficha marca Issues; el informe, Cierre de mes). */
  readonly sections: readonly string[];
}

export interface NavGroup {
  /** Etiqueta del grupo en grafito; solo la lleva Gestión. */
  readonly label: string | null;
  readonly items: readonly NavItem[];
}

export const isManager = (me: Pick<Me, "roles">): boolean => me.roles.includes("forge-manager");

const count = (value: number | undefined): string | null =>
  value && value > 0 ? String(value) : null;

/** Horas cuenta días: «1 día», «3 días». */
const days = (value: number): string | null =>
  value > 0 ? `${value} ${value === 1 ? "día" : "días"}` : null;

const item = (
  to: string,
  label: string,
  pending: string | null = null,
  sections: readonly string[] = [],
): NavItem => ({ to, label, count: pending, sections: [to, ...sections] });

export const navigation = (me: Pick<Me, "roles"> & { counters: MenuCounters }): NavGroup[] => {
  const { counters } = me;
  const management = isManager(me)
    ? [
        item("/projects", "Proyectos"),
        item("/period-close", "Cierre de mes", null, ["/reports"]),
        item("/catalog", "Catálogo", count(counters.catalog)),
        item("/health", "Salud", count(counters.health)),
      ]
    : [item("/projects", "Proyectos")];
  return [
    {
      label: null,
      items: [item("/", "Tu trabajo"), item("/work-items", "Issues"), item("/team", "Equipo")],
    },
    { label: null, items: [item("/timesheet", "Horas", days(counters.timesheet))] },
    { label: "Gestión", items: management },
    { label: null, items: [item("/settings", "Ajustes", count(counters.settings))] },
  ];
};

/** La sección activa: `/` solo en Tu trabajo; el resto, también en sus rutas de detalle. */
export const isActive = (navItem: NavItem, pathname: string): boolean =>
  navItem.sections.some((section) =>
    section === "/" ? pathname === "/" : pathname === section || pathname.startsWith(`${section}/`),
  );
