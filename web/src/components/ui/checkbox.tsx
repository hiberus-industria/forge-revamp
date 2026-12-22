import { Check, Minus } from "lucide-react";
import { Checkbox as K } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

/** Casilla de 16 px con 44 px donde pulsar. A medias (`indeterminate`) si solo hay algunas. */
export function Checkbox({ className, ...props }: React.ComponentProps<typeof K.Root>) {
  return (
    <K.Root
      data-slot="checkbox"
      className={cn(
        "relative flex size-4 flex-none cursor-pointer items-center justify-center rounded-[3px] bg-sheet text-on-ink shadow-[inset_0_0_0_1.5px_var(--graphite)] before:absolute before:-inset-3.5 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-ink data-[state=checked]:shadow-none data-[state=indeterminate]:bg-ink data-[state=indeterminate]:shadow-none",
        className,
      )}
      {...props}
    >
      <K.Indicator className="group grid place-content-center">
        <Check
          aria-hidden
          strokeWidth={3}
          className="size-3 group-data-[state=indeterminate]:hidden"
        />
        <Minus
          aria-hidden
          strokeWidth={3}
          className="hidden size-3 group-data-[state=indeterminate]:block"
        />
      </K.Indicator>
    </K.Root>
  );
}
