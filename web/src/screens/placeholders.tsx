import { Link } from "@tanstack/react-router";
import { useCurrentMe } from "../app-context.tsx";
import { EmptyState, PageHeader, Sheet } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { formatMonth, madridDate, monthName } from "../locale.ts";

/**
 * Pantallas sin datos todavía (P2.1a): cada una ya tiene su anatomía y explica qué contará y por
 * qué está vacía. Las rellenan los paquetes que traen sus datos (docs/phases/phase-2.md y 3).
 */
const thisMonth = () => formatMonth(madridDate(new Date()));

export function IssuesScreen() {
  return (
    <>
      <PageHeader
        context={thisMonth()}
        title="Aún no hay issues con uso de IA."
        lead="Aquí estarán las issues en curso y las entregadas, cada una con su coste, sus sesiones y lo normal de su tipo."
      />
      <Sheet title="Issues">
        <EmptyState
          message="Forge todavía no ha enlazado ninguna issue de GitHub."
          why="Las enlaza por la rama: cuando uses IA en la rama de una issue, aparecerá aquí."
        />
      </Sheet>
    </>
  );
}

export function WorkItemScreen() {
  return (
    <>
      <PageHeader context="Issues" title="Esta issue aún no tiene ficha." />
      <Sheet title="Sesiones e hitos">
        <EmptyState
          message="No hay sesiones ni hitos que dibujar."
          why="La ficha se llena cuando Forge enlaza usos de IA y la PR de la issue."
          action={
            <Button asChild>
              <Link to="/work-items" activeOptions={{ exact: true }}>
                Ver las issues
              </Link>
            </Button>
          }
        />
      </Sheet>
    </>
  );
}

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

export function TimesheetScreen() {
  return (
    <>
      <PageHeader
        context={thisMonth()}
        title="No hay días por confirmar."
        lead="Cuando lleguen tus usos de IA, aquí repartirás cada día entre tus tareas de Redmine y lo confirmarás."
      />
      <Sheet title="Hoy">
        <EmptyState
          message="No hay uso de IA que repartir."
          why="Lo que hagas hoy aparecerá aquí para confirmarlo al acabar el día."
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

export function PeriodCloseScreen() {
  const month = monthName(madridDate(new Date()).month);
  return (
    <>
      <PageHeader
        context={thisMonth()}
        title={`${month.charAt(0).toUpperCase()}${month.slice(1)} sigue abierto.`}
        lead="Al cerrar el mes, sus cifras pasan a definitivas y salen los informes de cliente."
      />
      <Sheet title="Lo que falta para cerrar">
        <EmptyState
          message="Todavía no hay nada que revisar."
          why="Aquí aparecerán los modelos sin decidir, los días sin confirmar y el total por suscripción."
        />
      </Sheet>
    </>
  );
}

export function ReportsScreen() {
  return (
    <>
      <PageHeader context="Cierre de mes" title="No hay informes de cliente todavía." />
      <Sheet title="Informe">
        <EmptyState
          message="Los informes salen de cerrar un mes."
          why="Se abren desde los meses cerrados de Cierre de mes y desde cada cliente en Proyectos."
          action={
            <Button asChild>
              <Link to="/period-close" activeOptions={{ exact: true }}>
                Ir a Cierre de mes
              </Link>
            </Button>
          }
        />
      </Sheet>
    </>
  );
}

export function CatalogScreen() {
  return (
    <>
      <PageHeader
        context="Catálogo"
        title="Nada por decidir."
        lead="Aquí se asigna cliente a los proyectos de Redmine y se identifican los modelos nuevos."
      />
      <Sheet title="El catálogo">
        <EmptyState
          message="Aún no hay proyectos en el catálogo."
          why="Forge los trae de Redmine. Solo tendrás que asignarles cliente."
        />
      </Sheet>
    </>
  );
}

const devices = (n: number) => (n === 1 ? "1 dispositivo" : `${n} dispositivos`);

export function HealthScreen() {
  const me = useCurrentMe();
  const failing = me.counters.health ?? 0;
  return (
    <>
      <PageHeader
        context="Salud"
        title={failing > 0 ? `${devices(failing)} del equipo no envían bien.` : "Todo llega."}
        lead={
          failing > 0
            ? "Sin conexión desde hace más de 48 horas o con una herramienta en pausa."
            : "Ningún dispositivo lleva más de 48 horas sin conexión ni tiene herramientas en pausa."
        }
      />
      <Sheet title="Dispositivos">
        <EmptyState
          message="El detalle de cada dispositivo llega con la pantalla de Salud."
          why="Por ahora, cada persona ve los suyos con «forge status» y «forge doctor»."
        />
      </Sheet>
    </>
  );
}

export function SettingsScreen() {
  const me = useCurrentMe();
  const failing = me.counters.settings;
  return (
    <>
      <PageHeader
        context="Ajustes"
        title={
          failing > 0
            ? `${devices(failing)} ${failing === 1 ? "tuyo no envía" : "tuyos no envían"} bien.`
            : "Todo al día."
        }
        lead={
          failing > 0
            ? "Sin conexión desde hace más de 48 horas o con una herramienta en pausa. Ejecuta «forge doctor» en él."
            : "Tus dispositivos se conectan y leen todas sus herramientas."
        }
      />
      <Sheet title="Cuenta">
        <EmptyState
          message={me.name}
          why={`${me.email}. Tu acceso a Forge lo gestiona Keycloak.`}
        />
      </Sheet>
    </>
  );
}

export function OnboardingScreen() {
  return (
    <>
      <PageHeader
        context="Primeros pasos"
        title="Instala Forge en tu equipo."
        lead="Forge lee los metadatos de uso de tus herramientas de IA: nunca tus prompts, respuestas ni código."
      />
      <Sheet title="Instalar">
        <EmptyState
          message="Los primeros pasos guiados llegan pronto."
          why="Mientras tanto, pide el comando de instalación a quien gestiona Forge."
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
