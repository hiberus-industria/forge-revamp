import { Link } from "@tanstack/react-router";
import { EmptyState, PageHeader, Sheet } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { formatMonth, madridDate } from "../locale.ts";

/**
 * Pantallas sin datos todavía (P2.1a): cada una ya tiene su anatomía y explica qué contará y por
 * qué está vacía. Las rellenan los paquetes que traen sus datos (docs/phases/phase-2.md y 3).
 */
const thisMonth = () => formatMonth(madridDate(new Date()));

export function TeamScreen() {
  return (
    <>
      <PageHeader
        context={thisMonth()}
        title="Aún no hay issues entregadas con las que aprender."
        lead="Para comparar, cada tipo de issue necesita al menos 10 entregadas en el periodo."
      />
      <Sheet title="Las cifras">
        <EmptyState
          message="Sin issues entregadas, no hay nada que comparar."
          why="Coste y ciclo, qué salió, cómo se trabajó, modelo y esfuerzo, y por herramienta: todo sale de las issues entregadas."
        />
      </Sheet>
    </>
  );
}

export function ProjectsScreen() {
  return (
    <>
      <PageHeader
        context={thisMonth()}
        title="Aún no hay gasto por proyecto."
        lead="Aquí verás cuánta IA lleva cada proyecto por hora de Redmine, de más a menos."
      />
      <Sheet title="Proyectos">
        <EmptyState
          message="Este mes no hay uso de IA imputado a ningún proyecto."
          why="Los usos se imputan a tareas de Redmine por la rama de la issue o desde Horas."
        />
      </Sheet>
    </>
  );
}

/** Ruta de manager abierta sin el rol: se dice por qué, sin enseñar nada. */
export function ManagerOnly(props: { screen: string }) {
  return (
    <>
      <PageHeader context={props.screen} title={`${props.screen} es para managers.`} />
      <Sheet title="Acceso">
        <EmptyState
          message="Tu cuenta no tiene el rol de manager."
          why="Si lo necesitas, pide el rol forge-manager a quien gestiona Forge."
          action={
            <Button asChild>
              <Link to="/" activeOptions={{ exact: true }}>
                Ir a Tu trabajo
              </Link>
            </Button>
          }
        />
      </Sheet>
    </>
  );
}

export function NotFoundScreen() {
  return (
    <>
      <PageHeader context="Forge" title="Esta página no existe." />
      <Sheet title="Dirección">
        <EmptyState
          message="Puede que el enlace esté mal copiado o que la página ya no exista."
          action={
            <Button asChild>
              <Link to="/" activeOptions={{ exact: true }}>
                Ir a Tu trabajo
              </Link>
            </Button>
          }
        />
      </Sheet>
    </>
  );
}
