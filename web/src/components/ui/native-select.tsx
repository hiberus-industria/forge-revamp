import { ChevronDown } from "lucide-react";
import type * as React from "react";
import { cn } from "@/lib/utils";
import { field } from "./input.tsx";

export interface SelectOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
}

/**
 * Desplegable de los formularios: el nativo, con el aspecto de los campos. El `Select` de Radix
 * inyecta estilos en línea que la CSP bloquea; los filtros usan `Facet`.
 */
export function NativeSelect({
  className,
  options,
  ...props
}: Omit<React.ComponentProps<"select">, "children"> & { options: readonly SelectOption[] }) {
  return (
    <span className={cn("relative flex min-w-0", className)}>
      <select
        data-slot="native-select"
        className={cn(field, "w-full cursor-pointer appearance-none truncate pr-8")}
        {...props}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown
        aria-hidden
        className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-graphite"
      />
    </span>
  );
}
