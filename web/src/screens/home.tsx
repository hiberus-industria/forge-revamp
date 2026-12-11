import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { unwrap } from "../api/client.ts";
import { useApp, useCurrentMe } from "../app-context.tsx";
import { EmptyState, LoadFailed, PageHeader, Sheet, Sheets } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { cn } from "../lib/utils.ts";
import { formatEuros, formatWeek, madridDate, monthName, workWeek } from "../locale.ts";
import {
  forecastNote,
  hasSpend,
  type MonthSpend,
  type SpendCell,
  spendCells,
  spendTitle,
} from "./home-spend.ts";

/** El nombre de pila para el saludo; el nombre completo va en la navegación. */
export const firstName = (name: string): string => name.trim().split(/\s+/)[0] ?? name;

/** Tu trabajo (D36): la semana de la persona. P2.2b trae su gasto del mes; las issues, P3.4b. */
export function HomeScreen() {
  const { api } = useApp();
  const me = useCurrentMe();
  const today = madridDate(new Date());
  const home = useQuery({
    queryKey: ["dashboards", "home"],
    queryFn: async () => unwrap(await api.GET("/v1/dashboards/home")),
  });
  return (
    <>
      <PageHeader
        context={formatWeek(workWeek(today))}
        title={`${firstName(me.name)}, tu semana aún está en blanco.`}
        lead="Aquí verás las issues en las que trabajaste con IA, lo que costó cada una y tu gasto del mes."
      />
      <Sheets>
        <Sheet title="Tus issues">
          <EmptyState
            message="Todavía no hay issues con uso de IA."
            why="Forge las reconoce por la rama en la que trabajas y las valora cuando llegan tus usos."
            action={
              <Button asChild>
                <Link to="/settings" activeOptions={{ exact: true }}>
                  Ver tus dispositivos
                </Link>
              </Button>
            }
          />
        </Sheet>
        {home.error ? (
          <Sheet title={`Tu gasto en ${monthName(today.month)}`}>
            <LoadFailed what="tu gasto del mes" onRetry={() => void home.refetch()} />
          </Sheet>
        ) : home.data ? (
          <SpendSheet spend={home.data.spend} today={home.data.today} />
        ) : (
          <Sheet title={`Tu gasto en ${monthName(today.month)}`}>
            <p className="text-graphite">Cargando…</p>
          </Sheet>
        )}
      </Sheets>
    </>
  );
}

/**
 * Hoja «Tu gasto en <mes>» (D82, visual-direction § Tu trabajo): una columna por día, el total en el
 * título, la previsión al margen y el coste de cada suscripción en una línea. Sin rojo.
 */
function SpendSheet(props: { spend: MonthSpend; today: string }) {
  const { spend } = props;
  const note = forecastNote(spend);
  if (!hasSpend(spend)) {
    return (
      <Sheet title={spendTitle(spend)}>
        <EmptyState
          message="Aún no hay gasto valorado este mes."
          why="Forge calcula el coste de cada uso con el precio de su suscripción."
        />
      </Sheet>
    );
  }
  const cells = spendCells(spend, props.today);
  const columns = { gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))` };
  return (
    <Sheet title={spendTitle(spend)} aside={note ? <span className="pencil">{note}</span> : null}>
      <ol aria-label="Gasto por día" className="grid h-14 items-end gap-[3px]" style={columns}>
        {cells.map((cell) => (
          <li
            key={cell.n}
            title={cell.label}
            aria-label={cell.label}
            className="flex h-full items-end"
          >
            <Bar cell={cell} />
          </li>
        ))}
      </ol>
      <div aria-hidden className="mt-1 grid gap-[3px] border-t border-rule pt-0.5" style={columns}>
        {cells.map((cell) => (
          <span
            key={cell.n}
            className={cn(
              "type-day-number text-center",
              cell.isToday ? "highlight-label text-ink" : "text-graphite @max-[760px]:invisible",
            )}
          >
            {cell.n}
          </span>
        ))}
      </div>
      <p className="type-caption mt-4 flex flex-wrap gap-x-5 gap-y-1 text-graphite">
        {spend.subscriptions.map((s) => (
          <span key={s.id}>
            {s.name} <span className="num ink">{formatEuros(s.costEur)}</span>
          </span>
        ))}
      </p>
    </Sheet>
  );
}

/** Alto de la tira en px (h-14 = 56 px, con 4 px de aire arriba). */
const BAR_MAX = 52;

function Bar({ cell }: { cell: SpendCell }) {
  switch (cell.kind) {
    case "confirmed":
    case "unconfirmed":
      return (
        <span
          className={cn(
            "block w-full rounded-t-[2px]",
            cell.kind === "confirmed" ? "bg-ink" : "hatch",
          )}
          style={{ height: `${Math.round(cell.height * BAR_MAX)}px` }}
        />
      );
    case "empty":
      return <span className="block h-0.5 w-full bg-rule" />;
    case "future":
      return <span className="block w-full border-t-2 border-dashed border-rule" />;
    case "off":
      return null;
  }
}
