import { ChevronDown } from "lucide-react";
import { Accordion as A } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Filas que se abren en su sitio, una cada vez. Para una explicación corta: el contenido sigue en la
 * misma hoja, alineado con el nombre, sin caja ni fondo propios. Si hay mucho que enseñar, una ficha.
 */
export const Accordion = (props: Omit<A.AccordionSingleProps, "type" | "collapsible">) => (
  <A.Root type="single" collapsible data-slot="accordion" {...props} />
);

export const AccordionItem = ({ className, ...props }: React.ComponentProps<typeof A.Item>) => (
  <A.Item
    data-slot="accordion-item"
    className={cn("border-b border-rule last:border-b-0", className)}
    {...props}
  />
);

export function AccordionTrigger({
  className,
  children,
  ...props
}: React.ComponentProps<typeof A.Trigger>) {
  return (
    <A.Header asChild>
      <h3 className="font-normal">
        <A.Trigger
          data-slot="accordion-trigger"
          className={cn(
            "group flex w-full cursor-pointer items-center gap-4 text-left outline-offset-[-2px] hover:bg-hover-veil",
            className,
          )}
          {...props}
        >
          {children}
          <ChevronDown
            aria-hidden
            className="size-4 flex-none text-graphite transition-transform duration-200 group-data-[state=open]:rotate-180"
          />
        </A.Trigger>
      </h3>
    </A.Header>
  );
}

export const AccordionContent = ({
  className,
  ...props
}: React.ComponentProps<typeof A.Content>) => (
  <A.Content data-slot="accordion-content" className={className} {...props} />
);
