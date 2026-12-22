import { Link } from "@tanstack/react-router";
import { Empty, PageHeader, Section } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";

const goHome = (
  <Button asChild>
    <Link to="/" search={{}}>
      Ir a Tu trabajo
    </Link>
  </Button>
);

/** Ruta de manager abierta sin el rol: se dice por qué, sin enseñar nada. */
export function ManagerOnly(props: { screen: string }) {
  return (
    <>
      <PageHeader context={props.screen} title={`${props.screen} es para managers`} />
      <Section title="Acceso">
        <Empty message="Pide el rol forge-manager a quien gestiona Forge." action={goHome} />
      </Section>
    </>
  );
}

export function NotFoundScreen() {
  return (
    <>
      <PageHeader context="Forge" title="Esta página no existe" />
      <Section title="Dirección">
        <Empty message="Puede que el enlace esté mal copiado." action={goHome} />
      </Section>
    </>
  );
}
