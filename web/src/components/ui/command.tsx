import { Command as C } from "cmdk";
import { Check, Search } from "lucide-react";
import type * as React from "react";
import { cn } from "@/lib/utils";
import { field } from "./input.tsx";

/** Elegir escribiendo: la lista de shadcn (cmdk). Flechas para moverse, Intro para elegir. */
export function Command({ className, ...props }: React.ComponentProps<typeof C>) {
  return (
    <C
      data-slot="command"
      loop
      className={cn("flex min-h-0 flex-col gap-1.5 outline-none", className)}
      {...props}
    />
  );
}

export function CommandInput({ className, ...props }: React.ComponentProps<typeof C.Input>) {
  return (
    <div className="relative">
      <Search
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-graphite"
      />
      <C.Input
        data-slot="command-input"
        className={cn(field, "w-full pl-8", className)}
        {...props}
      />
    </div>
  );
}

export function CommandList({ className, ...props }: React.ComponentProps<typeof C.List>) {
  return (
    <C.List
      data-slot="command-list"
      className={cn("max-h-80 scroll-py-1 overflow-y-auto outline-none", className)}
      {...props}
    />
  );
}

export const CommandEmpty = C.Empty;

const plain = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

/** Filtro por trozo de texto, sin tildes ni mayúsculas: cmdk puntúa letras sueltas y sorprende. */
export const matches = (value: string, search: string, keywords?: string[]): number =>
  plain((keywords?.length ? keywords : [value]).join(" ")).includes(plain(search.trim())) ? 1 : 0;

/** En lugar de la lista: buscando, sin resultados o un error. */
export const CommandStatus = (props: { children: React.ReactNode }) => (
  <p role="status" className="type-caption px-2 py-2 text-graphite">
    {props.children}
  </p>
);

export function CommandGroup({ className, ...props }: React.ComponentProps<typeof C.Group>) {
  return (
    <C.Group
      data-slot="command-group"
      className={cn(
        "[&_[cmdk-group-heading]]:type-caption [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-graphite",
        className,
      )}
      {...props}
    />
  );
}

export function CommandItem({
  className,
  children,
  checked = false,
  ...props
}: React.ComponentProps<typeof C.Item> & { checked?: boolean }) {
  return (
    <C.Item
      data-slot="command-item"
      className={cn(
        "flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 data-[disabled=true]:text-graphite data-[selected=true]:bg-hover-veil pointer-coarse:min-h-11",
        className,
      )}
      {...props}
    >
      <span className="min-w-0 flex-1">{children}</span>
      {checked ? <Check aria-hidden className="size-4 flex-none" /> : null}
    </C.Item>
  );
}

/** Lo que no se pudo leer, dentro de la lista, y cómo reintentarlo (D220). El filtro no lo esconde. */
export const CommandFailed = (props: { what: string; onRetry: () => void }) => (
  <>
    <CommandStatus>{`No se pudieron cargar ${props.what}.`}</CommandStatus>
    <CommandItem forceMount value="retry" onSelect={props.onRetry}>
      Reintentar
    </CommandItem>
  </>
);
