import { Tabs as T } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

/** Pestañas de una pantalla: cambian lo que hay debajo. */
export const Tabs = T.Root;
export const TabsContent = T.Content;

export function TabsList({ className, ...props }: React.ComponentProps<typeof T.List>) {
  return (
    <T.List
      data-slot="tabs-list"
      className={cn(
        "mb-6 flex gap-6 overflow-x-auto border-b border-rule [scrollbar-width:none]",
        className,
      )}
      {...props}
    />
  );
}

/**
 * Radix enfoca la pestaña por código al pulsarla y el navegador lo toma por teclado: `data-pointer`
 * quita el anillo de foco al ratón y al dedo, y vuelve con la primera tecla.
 */
export function TabsTrigger({ className, ...props }: React.ComponentProps<typeof T.Trigger>) {
  return (
    <T.Trigger
      data-slot="tabs-trigger"
      onPointerDown={(e) => e.currentTarget.setAttribute("data-pointer", "")}
      onKeyDown={(e) => e.currentTarget.removeAttribute("data-pointer")}
      onBlur={(e) => e.currentTarget.removeAttribute("data-pointer")}
      className={cn(
        "-mb-px flex h-10 rounded-t-sm outline-offset-[-2px] data-pointer:outline-none flex-none cursor-pointer items-center gap-2 border-b-[3px] border-transparent whitespace-nowrap text-graphite hover:text-ink data-[state=active]:border-highlighter data-[state=active]:font-strong data-[state=active]:text-ink pointer-coarse:h-11",
        className,
      )}
      {...props}
    />
  );
}
