import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Botones de DESIGN.md › components: principal en tinta (uno por pantalla), secundario con borde
 * `rule`, enlace de acción subrayado y destructivo a lápiz rojo. 40 px; 44 px (`lg`) solo para la
 * acción principal de la cabecera o del pie de una hoja. Deshabilitado, mantiene su nombre.
 */
const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md border-0 text-base leading-6 font-strong whitespace-nowrap no-underline select-none disabled:cursor-not-allowed disabled:bg-transparent disabled:text-graphite disabled:shadow-[inset_0_0_0_1px_var(--rule)]",
  {
    variants: {
      variant: {
        primary: "bg-ink text-on-ink",
        secondary: "bg-transparent text-ink shadow-[inset_0_0_0_1px_var(--rule)]",
        danger: "bg-transparent text-red-pencil shadow-[inset_0_0_0_1px_var(--red-pencil)]",
        link: "h-auto bg-transparent p-0 font-normal text-ink underline underline-offset-3",
      },
      size: {
        default: "h-10 px-4",
        lg: "h-11 px-5",
      },
    },
    compoundVariants: [{ variant: "link", className: "h-auto px-0" }],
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
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}

export { Button, buttonVariants };
