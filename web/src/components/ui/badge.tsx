import type { ReactNode } from "react";

/** Una condición de lo que nombra («interno», «archivado»), a su lado. Sin color: no es un aviso. */
export const Badge = (props: { children: ReactNode }) => (
  <span
    data-slot="badge"
    className="type-caption ml-2 inline-flex rounded-md px-1.5 whitespace-nowrap text-graphite shadow-[inset_0_0_0_1px_var(--rule)]"
  >
    {props.children}
  </span>
);
