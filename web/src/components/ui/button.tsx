import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Botones (DESIGN.md › Components): principal en tinta (uno por pantalla), secundario con borde,
 * `ghost` para iconos y acciones de una fila, enlace subrayado y destructivo a lápiz rojo. Todos
 * miden 36 px y, con el dedo, 44. Deshabilitado, mantiene su nombre.
 */
const buttonVariants = cva(
  "type-body inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-md whitespace-nowrap select-none disabled:cursor-not-allowed [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary:
          "font-strong no-underline bg-ink text-on-ink hover:bg-ink/90 disabled:bg-track disabled:text-graphite",
        secondary:
          "font-strong no-underline bg-sheet text-ink shadow-[inset_0_0_0_1px_var(--rule)] hover:shadow-[inset_0_0_0_1px_var(--graphite)] disabled:text-graphite disabled:hover:shadow-[inset_0_0_0_1px_var(--rule)]",
        ghost: "text-ink no-underline hover:bg-hover-veil disabled:text-graphite",
        danger:
          "font-strong no-underline bg-sheet text-red-pencil shadow-[inset_0_0_0_1px_var(--red-pencil)] hover:bg-red-pencil/8",
        // Sobre la barra de lo marcado, que es de tinta.
        bar: "text-on-ink no-underline hover:bg-on-ink/15 disabled:text-on-ink/60",
        link: "link disabled:text-graphite disabled:no-underline",
      },
      size: {
        default: "h-9 px-4 pointer-coarse:h-11",
        icon: "size-9 pointer-coarse:size-11",
        inline: "h-auto",
      },
    },
    compoundVariants: [
      {
        variant: "link",
        // Alrededor del texto, más sitio donde pulsar sin mover las líneas.
        className:
          "relative h-auto px-0 before:absolute before:-inset-x-1 before:-inset-y-2.5 pointer-coarse:h-auto",
      },
    ],
    defaultVariants: { variant: "secondary", size: "default" },
  },
);

type ButtonProps = React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean };

function Button({ className, variant, size, asChild = false, ...props }: ButtonProps) {
  const Comp = asChild ? Slot.Root : "button";
  return (
    <Comp
      data-slot="button"
      {...(asChild ? {} : { type: "button" as const })}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}

export { Button, buttonVariants };
