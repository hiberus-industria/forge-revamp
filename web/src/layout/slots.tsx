import { createContext, type ReactNode, useContext, useState } from "react";
import { createPortal } from "react-dom";

/**
 * Los sitios del marco donde escribe cada pantalla: la barra de arriba y, abajo, la de lo marcado.
 * Viven fuera de la página, así que no se mueven al cambiar de una a otra.
 */
type Slot = "bar" | "float";
type Slots = Readonly<Record<Slot, HTMLElement | null>>;
const Context = createContext<Slots>({ bar: null, float: null });

export function SlotsProvider(props: {
  children: (refs: Readonly<Record<Slot, (el: HTMLElement | null) => void>>) => ReactNode;
}) {
  const [bar, setBar] = useState<HTMLElement | null>(null);
  const [float, setFloat] = useState<HTMLElement | null>(null);
  return (
    <Context.Provider value={{ bar, float }}>
      {props.children({ bar: setBar, float: setFloat })}
    </Context.Provider>
  );
}

/** Pinta en uno de esos sitios; sin marco (error de acceso), nada. */
export function InSlot(props: { name: Slot; children: ReactNode }) {
  const slot = useContext(Context)[props.name];
  return slot ? createPortal(props.children, slot) : null;
}
