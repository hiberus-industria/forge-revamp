import type * as React from "react";
import { cn } from "@/lib/utils";

/** Aspecto común de todo lo que se rellena o se elige: campos, desplegables y selectores. */
export const field =
  "type-body h-9 min-w-0 rounded-md bg-sheet px-3 text-ink shadow-[inset_0_0_0_1px_var(--rule)] placeholder:text-graphite hover:shadow-[inset_0_0_0_1px_var(--graphite)] disabled:cursor-not-allowed disabled:text-graphite aria-invalid:shadow-[inset_0_0_0_1px_var(--red-pencil)] pointer-coarse:h-11";

export function Input({ className, ...props }: React.ComponentProps<"input">) {
  return <input data-slot="input" className={cn(field, "w-full", className)} {...props} />;
}

/** Un campo con su etiqueta encima y, debajo, su ayuda o su error. */
export function Field(props: {
  label: string;
  htmlFor: string;
  hint?: React.ReactNode;
  error?: string | null | undefined;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", props.className)}>
      <label htmlFor={props.htmlFor} className="type-caption text-graphite">
        {props.label}
      </label>
      {props.children}
      {props.error ? (
        <p role="alert" id={`${props.htmlFor}-hint`} className="type-caption text-red-pencil">
          {props.error}
        </p>
      ) : props.hint ? (
        <p id={`${props.htmlFor}-hint`} className="type-caption text-graphite">
          {props.hint}
        </p>
      ) : null}
    </div>
  );
}
