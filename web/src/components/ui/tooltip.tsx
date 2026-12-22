import { Info } from "lucide-react";
import { Tooltip as T } from "radix-ui";
import {
  type ComponentProps,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useState,
} from "react";
import { cn } from "@/lib/utils";

export const TooltipProvider = T.Provider;
export const Tooltip = T.Root;
export const TooltipTrigger = T.Trigger;

export function TooltipContent({
  className,
  sideOffset = 6,
  ...props
}: ComponentProps<typeof T.Content>) {
  return (
    <T.Portal>
      <T.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        collisionPadding={12}
        className={cn(
          "type-caption z-50 max-w-64 rounded-md bg-ink px-2.5 py-1.5 text-pretty text-on-ink",
          className,
        )}
        {...props}
      />
    </T.Portal>
  );
}

/**
 * Una ayuda que también se abre al pulsar: con el dedo no hay «pasar por encima», y Radix cierra el
 * globo al pulsar su disparador. Se va al tocar fuera o al perder el foco.
 */
function Help(props: { trigger: ComponentProps<typeof T.Trigger>; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger
        {...props.trigger}
        onPointerDown={(e: PointerEvent) => e.preventDefault()}
        onClick={(e: MouseEvent) => {
          e.preventDefault();
          setOpen(true);
        }}
      />
      <TooltipContent>{props.children}</TooltipContent>
    </Tooltip>
  );
}

/** Qué significa una cifra, sin ocupar sitio en la página. */
export function Hint(props: { label: string; icon?: ReactNode; children: ReactNode }) {
  return (
    <Help
      trigger={{
        "aria-label": props.label,
        className:
          "relative -my-1 inline-flex size-6 cursor-help items-center justify-center rounded-sm align-middle text-graphite before:absolute before:-inset-1 pointer-coarse:before:-inset-2.5 hover:text-ink",
        children: props.icon ?? <Info aria-hidden className="size-3.5" />,
      }}
    >
      {props.children}
    </Help>
  );
}

/** Un término con su definición: subrayado de puntos, sin icono. Para columnas y medidas. */
export function Term(props: { hint: string; children: ReactNode }) {
  return (
    <Help
      trigger={{
        className:
          "cursor-help rounded-sm text-left underline decoration-graphite/60 decoration-dotted underline-offset-4",
        children: props.children,
      }}
    >
      {props.hint}
    </Help>
  );
}
