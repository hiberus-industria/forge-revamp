import { Dialog as D } from "radix-ui";
import type * as React from "react";
import { useInertApp } from "@/hooks/use-inert-app";
import { cn } from "@/lib/utils";

/** No modal para Radix (su bloqueo inyecta estilos que la CSP no admite): la página se queda `inert`. */
export const Dialog = (props: React.ComponentProps<typeof D.Root>) => (
  <D.Root modal={false} {...props} />
);
export const DialogTrigger = D.Trigger;
export const DialogClose = D.Close;

/**
 * Una pregunta corta o un formulario que no tiene sitio en la página. `alert` si confirma algo que no
 * se deshace: dice la consecuencia y no se cierra al pulsar fuera.
 */
export function DialogContent({
  title,
  description,
  alert = false,
  hideTitle = false,
  footer,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<typeof D.Content>, "title"> & {
  title: string;
  description?: React.ReactNode;
  alert?: boolean;
  /** El título solo para quien no ve el diálogo: ya lo dice lo que hay dentro. */
  hideTitle?: boolean;
  footer?: React.ReactNode;
}) {
  return (
    <D.Portal>
      <Body
        title={title}
        description={description}
        alert={alert}
        hideTitle={hideTitle}
        footer={footer}
        className={className}
        {...props}
      >
        {children}
      </Body>
    </D.Portal>
  );
}

function Body({
  title,
  description,
  alert,
  hideTitle,
  footer,
  className,
  children,
  ...props
}: React.ComponentProps<typeof DialogContent>) {
  useInertApp();
  const overlay = "fixed inset-0 z-40 bg-[rgba(12,17,32,0.45)]";
  return (
    <>
      {alert ? (
        <div aria-hidden className={overlay} />
      ) : (
        <D.Close asChild>
          <div aria-hidden className={overlay} />
        </D.Close>
      )}
      <D.Content
        data-slot="dialog-content"
        aria-modal
        {...(alert ? { role: "alertdialog" } : {})}
        {...(description ? {} : { "aria-describedby": undefined })}
        onInteractOutside={(e) => e.preventDefault()}
        className={cn(
          "fixed top-[18svh] left-1/2 z-50 flex max-h-[70svh] w-[min(440px,calc(100vw-32px))] -translate-x-1/2 flex-col gap-4 overflow-y-auto rounded-lg border border-graphite/60 bg-sheet p-5 text-ink outline-none",
          className,
        )}
        {...props}
      >
        <div className={hideTitle ? "sr-only" : undefined}>
          <D.Title className="type-title">{title}</D.Title>
          {description ? (
            <D.Description className="mt-1 text-pretty text-graphite">{description}</D.Description>
          ) : null}
        </div>
        {children}
        {footer ? <div className="flex flex-wrap justify-end gap-2">{footer}</div> : null}
      </D.Content>
    </>
  );
}
