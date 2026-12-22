import { X } from "lucide-react";
import { Dialog as D } from "radix-ui";
import type * as React from "react";
import { useInertApp } from "@/hooks/use-inert-app";
import { cn } from "@/lib/utils";
import { Button } from "./button.tsx";

/**
 * Panel que entra desde un borde (menú, filtros y, con poco ancho, el detalle de una fila). No modal para Radix (su bloqueo de la
 * página inyecta estilos que la CSP no admite): el velo tapa la página y `styles.css` la detiene.
 */
export const Sheet = (props: React.ComponentProps<typeof D.Root>) => (
  <D.Root modal={false} {...props} />
);
export const SheetClose = D.Close;

const SIDE = {
  left: "inset-y-0 left-0 w-72 max-w-[85vw]",
  right: "inset-y-0 right-0 w-[min(440px,92vw)]",
  bottom: "inset-x-0 bottom-0 max-h-[85dvh] rounded-t-lg",
} as const;

/** Solo existe con el panel abierto. */
const InertApp = () => {
  useInertApp();
  return null;
};

export function SheetContent({
  side,
  title,
  hideTitle = false,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<typeof D.Content>, "title"> & {
  side: keyof typeof SIDE;
  title: React.ReactNode;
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
          className={cn(
            "flex items-start justify-between gap-2 py-2 pr-2 pl-4 [&>h2]:py-1.5",
            hideTitle && "sr-only",
          )}
        >
          <D.Title className="type-title min-w-0 text-pretty break-words">{title}</D.Title>
          <D.Close asChild>
            <Button variant="ghost" size="icon" aria-label="Cerrar">
              <X aria-hidden />
            </Button>
          </D.Close>
        </div>
        {children}
        <InertApp />
      </D.Content>
    </D.Portal>
  );
}
