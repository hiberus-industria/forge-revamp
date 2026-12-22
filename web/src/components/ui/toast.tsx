import { X } from "lucide-react";
import { Toast as T } from "radix-ui";
import { useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import { Button } from "./button.tsx";

interface Item {
  readonly id: number;
  readonly text: string;
  readonly bad: boolean;
}
let items: readonly Item[] = [];
let last = 0;
const listeners = new Set<() => void>();
const set = (next: readonly Item[]) => {
  items = next;
  for (const l of listeners) l();
};

/** Lo que acaba de pasar, sin mover la página: hecho o fallido. El último sustituye al anterior. */
export const toast = (text: string, bad = false): void => {
  last += 1;
  set([{ id: last, text, bad }]);
};

export function Toaster() {
  const shown = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => items,
  );
  return (
    <T.Provider duration={6_000} label="Aviso" swipeDirection="down">
      {shown.map((i) => (
        <T.Root
          key={i.id}
          data-slot="toast"
          type={i.bad ? "foreground" : "background"}
          onOpenChange={(open) => !open && set(items.filter((x) => x.id !== i.id))}
          className="flex items-center gap-3 rounded-lg bg-ink py-1.5 pr-1.5 pl-4 text-on-ink"
        >
          {i.bad ? (
            <span aria-hidden className="size-2 flex-none rounded-[2px] bg-red-pencil" />
          ) : null}
          <T.Description className="min-w-0 flex-1 text-pretty">{i.text}</T.Description>
          <T.Close asChild>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Cerrar el aviso"
              className={cn("text-on-ink hover:bg-on-ink/10")}
            >
              <X aria-hidden />
            </Button>
          </T.Close>
        </T.Root>
      ))}
      <T.Viewport className="fixed bottom-4 left-1/2 z-60 m-0 flex w-[min(480px,calc(100vw-32px))] -translate-x-1/2 list-none flex-col gap-2 p-0 outline-none" />
    </T.Provider>
  );
}
