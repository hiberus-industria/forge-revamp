import { type ReactNode, useEffect, useState } from "react";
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
 * En la barra de lo marcado, el botón que abre una lista donde elegir escribiendo («Asignar a…»). Lo
 * que hay dentro es un `Command`; se cierra al elegir.
 */
export function Picker(props: {
  label: string;
  /** Qué se responde, para quien no ve la selección: «Asignar main a una tarea o issue». */
  ariaLabel?: string | undefined;
  disabled?: boolean;
  icon?: ReactNode;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="bar"
          aria-label={props.ariaLabel}
          disabled={props.disabled}
          className="px-3 font-strong"
        >
          {props.icon}
          {props.label}
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="center" sideOffset={12} className="w-[420px]">
        {props.children(() => setOpen(false))}
      </PopoverContent>
    </Popover>
  );
}
