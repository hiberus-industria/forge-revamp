import { X } from "lucide-react";
import { Dialog as D } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";
import { Button } from "./button.tsx";

/**
 * Panel que entra desde un borde (menú y filtros en móvil). No modal para Radix (su bloqueo de la
 * página inyecta estilos que la CSP no admite): el velo tapa la página y `styles.css` la detiene.
 */
export const Sheet = (props: React.ComponentProps<typeof D.Root>) => (
  <D.Root modal={false} {...props} />
);
export const SheetTrigger = D.Trigger;
export const SheetClose = D.Close;

const SIDE = {
  left: "inset-y-0 left-0 w-72 max-w-[85vw]",
  bottom: "inset-x-0 bottom-0 max-h-[85dvh] rounded-t-lg",
} as const;

export function SheetContent({
  side,
  title,
  hideTitle = false,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<typeof D.Content>, "title"> & {
  side: keyof typeof SIDE;
  title: string;
  hideTitle?: boolean;
}) {
  return (
    <D.Portal>
      <D.Close asChild>
        <div aria-hidden className="fixed inset-0 z-40 bg-[rgba(12,17,32,0.45)]" />
      </D.Close>
      <D.Content
        data-slot="sheet-content"
        aria-describedby={undefined}
        className={cn(
          "fixed z-50 flex flex-col overflow-y-auto bg-paper text-ink outline-none",
          SIDE[side],
          className,
        )}
        {...props}
      >
        <div
          className={cn("flex items-center justify-between py-2 pr-2 pl-4", hideTitle && "sr-only")}
        >
          <D.Title className="type-title">{title}</D.Title>
          <D.Close asChild>
            <Button variant="ghost" size="icon" aria-label="Cerrar">
              <X aria-hidden />
            </Button>
          </D.Close>
        </div>
        {children}
      </D.Content>
    </D.Portal>
  );
}
