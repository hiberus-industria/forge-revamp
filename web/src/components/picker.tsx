import { ChevronDown } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.tsx";

export const useDebounced = <T,>(value: T, ms: number): T => {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
};

/**
 * Un botón que abre una lista donde elegir escribiendo («Asignar a…»). Lo que hay dentro es un
 * `Command`; se cierra al elegir.
 */
export function Picker(props: {
  label: string;
  /** Qué se responde, para quien no ve la selección: «Asignar main a una tarea o issue». */
  ariaLabel?: string | undefined;
  disabled?: boolean;
  className?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          aria-label={props.ariaLabel}
          disabled={props.disabled}
          className={cn("pr-3", props.className)}
        >
          {props.label}
          <ChevronDown aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[420px]">
        {props.children(() => setOpen(false))}
      </PopoverContent>
    </Popover>
  );
}
