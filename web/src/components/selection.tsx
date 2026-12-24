import { X } from "lucide-react";
import { type ReactNode, useEffect, useId, useSyncExternalStore } from "react";
import { InSlot } from "../layout/slots.tsx";
import { List, ListRow } from "./list.tsx";
import { Button } from "./ui/button.tsx";
import { Checkbox } from "./ui/checkbox.tsx";

/*
 * Marcar varias filas y hacer algo con ellas (DESIGN.md › Dónde va cada acción). Solo hay una selección en la
 * página: marcar en otra lista suelta la anterior, y así solo hay una barra.
 */
interface State {
  readonly owner: string | null;
  readonly keys: ReadonlySet<string>;
}
const NONE: State = { owner: null, keys: new Set() };
let state = NONE;
const listeners = new Set<() => void>();
const set = (next: State) => {
  state = next;
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export interface Selection {
  readonly keys: ReadonlySet<string>;
  readonly all: boolean;
  readonly toggle: (key: string) => void;
  readonly toggleAll: () => void;
  readonly clear: () => void;
}

export const useSelection = (keys: readonly string[]): Selection => {
  const owner = useId();
  const now = useSyncExternalStore(subscribe, () => state);
  const live = now.owner === owner ? keys.filter((k) => now.keys.has(k)) : [];
  useEffect(
    () => () => {
      if (state.owner === owner) set(NONE);
    },
    [owner],
  );
  const selected = new Set(live);
  const all = keys.length > 0 && live.length === keys.length;
  return {
    keys: selected,
    all,
    toggle: (key) => {
      const next = new Set(selected);
      if (!next.delete(key)) next.add(key);
      set({ owner, keys: next });
    },
    toggleAll: () => set({ owner, keys: new Set(all ? [] : keys) }),
    clear: () => set(NONE),
  };
};

/** Marcar todo o nada, en la cabecera; con una sola fila no hace falta. */
export function SelectAll(props: { selection: Selection; count: number }) {
  const { selection: s } = props;
  return props.count > 1 ? (
    <Checkbox
      aria-label="Marcar todo"
      checked={s.all ? true : s.keys.size > 0 ? "indeterminate" : false}
      onCheckedChange={s.toggleAll}
    />
  ) : null;
}

/** Filas que se marcan: la casilla delante y toda la fila se pulsa. */
export function SelectList(props: {
  label: string;
  columns: string;
  mobile?: string;
  children: ReactNode;
}) {
  return (
    <List
      label={props.label}
      columns={`max-content ${props.columns}`}
      mobile={`max-content ${props.mobile ?? "minmax(0, 1fr)"}`}
    >
      {props.children}
    </List>
  );
}

export function SelectRow(props: {
  id: string;
  /** De qué es la casilla. */
  name: string;
  selection: Selection;
  /** Ya respondida (o no se puede): sin casilla. */
  done?: boolean;
  children: ReactNode;
}) {
  const { selection: s, id } = props;
  const on = s.keys.has(id);
  return (
    <ListRow interactive={!props.done} selected={on && !props.done} className="items-center">
      <span className="flex w-4 items-center">
        {props.done ? null : (
          <Checkbox
            aria-label={props.name}
            checked={on}
            onCheckedChange={() => s.toggle(id)}
            className="static before:inset-0"
          />
        )}
      </span>
      {props.children}
    </ListRow>
  );
}

/** Con un menú o un diálogo abierto, Esc es suyo. */
const FLOATING = "[data-radix-popper-content-wrapper], [role=dialog], [role=alertdialog]";

/**
 * La barra de lo marcado: aparece abajo al marcar algo, dice cuánto y ofrece lo que se puede hacer.
 * Se va con la ✕, con Esc o al terminar.
 */
export function SelectionBar(props: { selection: Selection; children: ReactNode }) {
  const { selection: s } = props;
  const n = s.keys.size;
  const { clear } = s;
  useEffect(() => {
    if (n === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector(FLOATING)) clear();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [n, clear]);
  if (n === 0) return null;
  return (
    <InSlot name="float">
      <div
        role="toolbar"
        aria-label="Acciones de lo marcado"
        data-slot="selection-bar"
        className="pointer-events-auto flex max-w-full items-center gap-1 rounded-lg bg-ink p-1.5 text-on-ink animate-in duration-150 fade-in slide-in-from-bottom-2 max-md:w-full"
      >
        <span aria-live="polite" className="px-3 whitespace-nowrap max-md:flex-1">
          {n} <span className="max-md:sr-only">{n === 1 ? "marcado" : "marcados"}</span>
        </span>
        {props.children}
        <Button variant="bar" size="icon" aria-label="Quitar la selección" onClick={clear}>
          <X aria-hidden />
        </Button>
      </div>
    </InSlot>
  );
}
