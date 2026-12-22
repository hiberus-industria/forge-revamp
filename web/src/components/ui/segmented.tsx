import { ToggleGroup } from "radix-ui";
import { cn } from "@/lib/utils";

/** Opciones excluyentes de una lista corta (periodo, alcance, detalle): un solo control. */
export function Segmented<T extends string>(props: {
  label: string;
  value: T;
  options: readonly { readonly id: T; readonly label: string }[];
  onChange: (id: T) => void;
  className?: string;
}) {
  return (
    <ToggleGroup.Root
      type="single"
      aria-label={props.label}
      value={props.value}
      // Pulsar la elegida no la quita: siempre hay una.
      onValueChange={(v) => v && props.onChange(v as T)}
      className={cn(
        "flex h-9 rounded-md bg-sheet p-[3px] shadow-[inset_0_0_0_1px_var(--rule)] pointer-coarse:h-11 pointer-coarse:p-0.5",
        props.className,
      )}
    >
      {props.options.map((o) => (
        <ToggleGroup.Item
          key={o.id}
          value={o.id}
          className="flex-auto cursor-pointer rounded-[3px] px-2 whitespace-nowrap @xl:px-3 text-graphite hover:text-ink data-[state=on]:bg-highlighter data-[state=on]:font-strong data-[state=on]:text-accent-foreground"
        >
          {o.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
