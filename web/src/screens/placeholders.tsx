import { Link } from "@tanstack/react-router";
import { EmptyState, PageHeader, Sheet } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";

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
