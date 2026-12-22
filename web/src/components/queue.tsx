import { type ReactNode, useState } from "react";
import { List, ListRow } from "./list.tsx";
import { Checkbox } from "./ui/checkbox.tsx";

export interface Selection {
  readonly keys: ReadonlySet<string>;
  readonly all: boolean;
  readonly toggle: (key: string) => void;
  readonly toggleAll: () => void;
  /** Tras responder: vuelve a la primera que quede. */
  readonly next: () => void;
}

/**
 * Lo que espera una respuesta se responde de una en una o varias a la vez, siempre con la misma
 * acción. Sin tocar nada está marcada la primera, así que responder pasa sola a la siguiente; con
 * `idle`, ninguna (listas donde nada espera).
 */
export const useSelection = (keys: readonly string[], idle = false): Selection => {
  const [marked, setMarked] = useState<ReadonlySet<string> | null>(null);
  const live = marked ? keys.filter((k) => marked.has(k)) : idle ? [] : keys.slice(0, 1);
  const selected = new Set(live);
  const all = keys.length > 0 && live.length === keys.length;
  return {
    keys: selected,
    all,
    toggle: (key) => {
      const next = new Set(selected);
      if (!next.delete(key)) next.add(key);
      setMarked(next);
    },
    toggleAll: () => setMarked(new Set(all ? [] : keys)),
    next: () => setMarked(null),
  };
};

/** Marcar todo o nada; con una sola no hay nada que elegir. */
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

/** «Asignar a…», «Asignar 3 a…» o «Asignar todo a…»: dice cuánto se responde de una vez. */
export const actionLabel = (verb: string, s: Selection, count: number): string =>
  s.keys.size <= 1 ? `${verb} a…` : `${verb} ${s.keys.size === count ? "todo" : s.keys.size} a…`;

/** Las acciones de una lista, en su cabecera; en móvil, a lo ancho. */
export const Actions = (props: { children: ReactNode }) => (
  <span data-actions className="flex gap-2 @max-xl:w-full @max-xl:[&>*]:flex-1">
    {props.children}
  </span>
);

/** Lo que espera, con una casilla por fila. La fila entera marca y desmarca. */
export function Queue(props: {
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

export function QueueRow(props: {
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
