import { cn } from "../lib/utils.ts";

export interface DayBar {
  readonly n: number;
  /** 0–1 sobre el día más alto. */
  readonly height: number;
  /** Confirmado (tinta), con uso sin confirmar (rayado) o nada que dibujar. */
  readonly fill: "ink" | "hatch" | "none";
  readonly today: boolean;
  /** «1 de diciembre: 15,10 €». */
  readonly label: string;
}

/** Una columna por día del mes: Tu gasto y Primeros pasos. Se leen los días 1, 10, 20, 30 y hoy. */
export function DayBars(props: { label: string; bars: readonly DayBar[]; height: number }) {
  const n = props.bars.length;
  const today = props.bars.find((b) => b.today)?.n ?? 0;
  const ticks = props.bars.filter(
    (b) => b.today || ((b.n === 1 || b.n % 10 === 0) && Math.abs(b.n - today) > 3),
  );
  return (
    <div data-chart>
      <ol
        aria-label={props.label}
        className="grid items-end gap-px border-b border-graphite/50 @xl:gap-0.5"
        style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))`, height: props.height }}
      >
        {props.bars.map((b) => (
          <li
            key={b.n}
            title={b.label}
            aria-label={b.label}
            className="flex h-full items-end justify-center"
          >
            {b.fill === "none" ? null : (
              <span
                className={cn(
                  "w-full max-w-6 rounded-t-[1px]",
                  b.fill === "ink" ? "bg-ink" : "hatch-fine",
                )}
                style={{ height: Math.max(3, Math.round(b.height * props.height)) }}
              />
            )}
          </li>
        ))}
      </ol>
      <div aria-hidden className="type-tick relative mt-1 h-4 text-graphite">
        {ticks.map((b) => (
          <span
            key={b.n}
            className={cn("absolute -translate-x-1/2", b.today && "today px-1")}
            style={{ left: `${((b.n - 0.5) / n) * 100}%` }}
          >
            {b.n}
          </span>
        ))}
      </div>
    </div>
  );
}
