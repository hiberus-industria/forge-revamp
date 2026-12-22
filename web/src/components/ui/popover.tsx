import { Popover as P } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

export const Popover = P.Root;
export const PopoverTrigger = P.Trigger;

/** Superficie que flota: hoja con borde en grafito, sin sombra. */
export const floating = "z-50 rounded-lg border border-graphite/60 bg-sheet text-ink outline-none";

export function PopoverContent({
  className,
  align = "start",
  sideOffset = 6,
  ...props
}: React.ComponentProps<typeof P.Content>) {
  return (
    <P.Portal>
      <P.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        collisionPadding={12}
        className={cn(floating, "w-72 max-w-[calc(100vw-24px)] p-1.5", className)}
        {...props}
      />
    </P.Portal>
  );
}
