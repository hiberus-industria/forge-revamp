import { Check, ChevronRight } from "lucide-react";
import { DropdownMenu as D } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";
import { floating } from "./popover.tsx";

/** No modal: el bloqueo de la página de Radix inyecta estilos en línea que la CSP no admite. */
export const DropdownMenu = (props: React.ComponentProps<typeof D.Root>) => (
  <D.Root modal={false} {...props} />
);
export const DropdownMenuTrigger = D.Trigger;

export function DropdownMenuContent({
  className,
  sideOffset = 6,
  ...props
}: React.ComponentProps<typeof D.Content>) {
  return (
    <D.Portal>
      <D.Content
        data-slot="dropdown-menu-content"
        sideOffset={sideOffset}
        collisionPadding={12}
        className={cn(floating, "min-w-48 p-1.5", className)}
        {...props}
      />
    </D.Portal>
  );
}

const item =
  "flex h-9 cursor-pointer items-center gap-2.5 rounded-md px-2.5 no-underline outline-none data-highlighted:bg-hover-veil pointer-coarse:h-11 [&_svg]:size-4 [&_svg]:text-graphite";

export function DropdownMenuItem({ className, ...props }: React.ComponentProps<typeof D.Item>) {
  return <D.Item data-slot="dropdown-menu-item" className={cn(item, className)} {...props} />;
}

export function DropdownMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof D.Separator>) {
  return (
    <D.Separator
      data-slot="dropdown-menu-separator"
      className={cn("-mx-1.5 my-1.5 h-px bg-rule", className)}
      {...props}
    />
  );
}

/** Un menú dentro de otro, para elegir el valor de una preferencia. */
export const DropdownMenuSub = D.Sub;

export function DropdownMenuSubTrigger({
  className,
  children,
  ...props
}: React.ComponentProps<typeof D.SubTrigger>) {
  return (
    <D.SubTrigger
      data-slot="dropdown-menu-sub-trigger"
      className={cn(item, "data-[state=open]:bg-hover-veil", className)}
      {...props}
    >
      {children}
      <ChevronRight aria-hidden className="ml-auto" />
    </D.SubTrigger>
  );
}

export function DropdownMenuSubContent({
  className,
  sideOffset = 8,
  ...props
}: React.ComponentProps<typeof D.SubContent>) {
  return (
    <D.Portal>
      <D.SubContent
        data-slot="dropdown-menu-sub-content"
        sideOffset={sideOffset}
        collisionPadding={12}
        className={cn(floating, "min-w-36 p-1.5", className)}
        {...props}
      />
    </D.Portal>
  );
}

export const DropdownMenuRadioGroup = D.RadioGroup;

export function DropdownMenuRadioItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof D.RadioItem>) {
  return (
    <D.RadioItem
      data-slot="dropdown-menu-radio-item"
      className={cn(
        "flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 outline-none data-highlighted:bg-hover-veil pointer-coarse:min-h-11",
        className,
      )}
      {...props}
    >
      <span className="min-w-0 flex-1">{children}</span>
      <D.ItemIndicator>
        <Check aria-hidden className="size-4" />
      </D.ItemIndicator>
    </D.RadioItem>
  );
}
