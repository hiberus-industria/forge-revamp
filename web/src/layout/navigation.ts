import type { Me, MenuCounters } from "../api/client.ts";

/**
 * Navegación de D95 (09 § Navegación, DESIGN.md › Layout): el trabajo de cada uno, la gestión del
 * área y, al pie, Ajustes. Los contadores de lo pendiente, a lápiz rojo; sin rol de manager, Gestión
 * solo tiene Proyectos.
 */
export interface NavItem {
  readonly to: string;
  readonly label: string;
  /** Cuánto hay pendiente; 0 si nada. */
  readonly count: number;
  /** Qué cuenta, para quien no ve el número: «2 días sin confirmar». */
  readonly countLabel: string | null;
  /** Rutas de detalle que marcan esta sección (la ficha marca Issues; el informe, Cierre de mes). */
  readonly sections: readonly string[];
}

export interface NavGroup {
  /** Etiqueta del grupo en grafito; solo la lleva Gestión. */
  readonly label: string | null;
  readonly items: readonly NavItem[];
}

export const isManager = (me: Pick<Me, "roles">): boolean => me.roles.includes("forge-manager");

/** «1 día sin confirmar», «4 por decidir»; nada a cero. */
const pending = (n: number | undefined, one: string, many: string) => ({
  count: n ?? 0,
  countLabel: n ? `${n} ${n === 1 ? one : many}` : null,
});

const item = (
  to: string,
  label: string,
  waiting: Pick<NavItem, "count" | "countLabel"> = { count: 0, countLabel: null },
  sections: readonly string[] = [],
): NavItem => ({ to, label, ...waiting, sections: [to, ...sections] });

export const navigation = (me: Pick<Me, "roles"> & { counters: MenuCounters }): NavGroup[] => {
  const { counters } = me;
  const management = isManager(me)
    ? [
        item("/projects", "Proyectos"),
        item("/period-close", "Cierre de mes", undefined, ["/reports"]),
        item("/catalog", "Catálogo", pending(counters.catalog, "por decidir", "por decidir")),
        item("/health", "Salud", pending(counters.health, "problema", "problemas")),
      ]
    : [item("/projects", "Proyectos")];
  return [
    {
      label: null,
      items: [
        item("/", "Tu trabajo"),
        item("/work-items", "Issues"),
        item("/team", "Equipo"),
        item(
          "/timesheet",
          "Horas",
          pending(counters.timesheet, "día sin confirmar", "días sin confirmar"),
        ),
      ],
    },
    { label: "Gestión", items: management },
    {
      label: null,
      items: [item("/settings", "Ajustes", pending(counters.settings, "problema", "problemas"))],
    },
  ];
};

/** La sección activa: `/` solo en Tu trabajo; el resto, también en sus rutas de detalle. */
export const isActive = (navItem: NavItem, pathname: string): boolean =>
  navItem.sections.some((section) =>
    section === "/" ? pathname === "/" : pathname === section || pathname.startsWith(`${section}/`),
  );
