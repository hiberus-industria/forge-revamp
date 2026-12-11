import { Link } from "@tanstack/react-router";
import { useCurrentMe } from "../app-context.tsx";
import { EmptyState, PageHeader, Sheet, Sheets } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { formatWeek, madridDate, monthName, workWeek } from "../locale.ts";

/** El nombre de pila para el saludo; el nombre completo va en la navegación. */
export const firstName = (name: string): string => name.trim().split(/\s+/)[0] ?? name;

/** Tu trabajo (D36): la semana de la persona. Sin datos hasta P2.2–P3.4b. */
export function HomeScreen() {
  const me = useCurrentMe();
  const today = madridDate(new Date());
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
        <Sheet title={`Tu gasto en ${monthName(today.month)}`}>
          <EmptyState
            message="Aún no hay gasto valorado este mes."
            why="Forge calcula el coste de cada uso con el precio de su suscripción."
          />
        </Sheet>
      </Sheets>
    </>
  );
}
