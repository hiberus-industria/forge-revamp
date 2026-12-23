import { Ellipsis } from "lucide-react";
import { Button } from "./ui/button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu.tsx";

/**
 * Lo que se puede hacer con una fila, siempre tras «⋯» y siempre en la última columna, aunque sea una
 * sola cosa (DESIGN.md › Dónde va cada acción). Lo que pide un dato o confirmar acaba en «…» y abre un diálogo.
 */
export function RowMenu(props: {
  /** «Osiris»: de quién son las acciones. */
  of: string;
  actions: readonly { readonly label: string; readonly run: () => void }[];
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Acciones de ${props.of}`}
          className="-mr-2.5 text-graphite hover:text-ink"
        >
          <Ellipsis aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {props.actions.map((a) => (
          <DropdownMenuItem key={a.label} onSelect={a.run}>
            {a.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
