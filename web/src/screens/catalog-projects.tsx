// Catálogo › Proyectos (visual-direction § Catálogo): los que están en Forge, agrupados por cliente,
// con tareas abiertas y personas; en su menú, cambiar de cliente y archivar (D147). Aparte, los demás
// de Redmine: sin horas recientes o descartados (D148), para dar de alta, descartar o recuperar.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { unwrap } from "../api/client.ts";
import { reading } from "../api/reading.ts";
import { useApp } from "../app-context.tsx";
import { Empty, INSET, LoadFailed, Loading, Section } from "../components/page.tsx";
import { RowMenu } from "../components/row-menu.tsx";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import { Dialog, DialogClose, DialogContent } from "../components/ui/dialog.tsx";
import { Input } from "../components/ui/input.tsx";
import { Segmented } from "../components/ui/segmented.tsx";
import { Table, TableCell, TableGroup, TableHead, TableRow } from "../components/ui/table.tsx";
import { toast } from "../components/ui/toast.tsx";
import { cn } from "../lib/utils.ts";
import { CandidateList, type CandidateOutcome, ClientOptions } from "./catalog-decide.tsx";
import {
  type Candidate,
  isOpenCandidate,
  matchesCandidate,
  type Project,
  projectGroups,
} from "./catalog-model.ts";
import { refreshCatalog, statusOf, useClients, useProjects } from "./catalog-queries.ts";
import { ClientDialog } from "./client-dialog.tsx";
import { usePeriods } from "./period-queries.ts";

type View = "forge" | "redmine";

export function ProjectsSection(props: {
  candidates: readonly Candidate[];
  outcomes: ReadonlyMap<number, CandidateOutcome>;
  onOutcome: (candidate: Candidate, outcome: CandidateOutcome | null) => void;
  justAdded: ReadonlySet<number>;
}) {
  const clients = useClients();
  const projects = useProjects();
  const [view, setView] = useState<View>("forge");
  const allClients = reading(clients);
  const allProjects = reading(projects);
  const groups = projectGroups(allClients.data ?? [], allProjects.data ?? []);
  // Los demás: ni por decidir ni decididos en esta visita desde «Por decidir», donde se quedan.
  const others = props.candidates.filter(
    (c) => !isOpenCandidate(c) && !props.outcomes.has(c.redmineProjectId),
  );
  return (
    <div className="flex flex-col items-start gap-4 [&>section]:w-full">
      {others.length > 0 ? (
        <Segmented
          label="Qué proyectos"
          value={view}
          options={[
            { id: "forge", label: "En Forge" },
            { id: "redmine", label: `Otros de Redmine (${others.length})` },
          ]}
          onChange={setView}
        />
      ) : null}
      {view === "redmine" && others.length > 0 ? (
        <OtherCandidates
          candidates={others}
          outcomes={props.outcomes}
          onOutcome={props.onOutcome}
        />
      ) : (
        <Section flush title="Proyectos">
          {allClients.failed || allProjects.failed ? (
            <div className={cn(INSET, "pb-5")}>
              <LoadFailed
                what="los proyectos"
                onRetry={() => {
                  void clients.refetch();
                  void projects.refetch();
                }}
              />
            </div>
          ) : groups.length === 0 ? (
            <div className={cn(INSET, "pb-5")}>
              {allClients.data && allProjects.data ? (
                <Empty message="Aún no hay proyectos: dales cliente en «Por decidir»." />
              ) : (
                <Loading />
              )}
            </div>
          ) : (
            <Table aria-label="Proyectos">
              <thead>
                <tr>
                  <TableHead>Proyecto</TableHead>
                  <TableHead num wide>
                    Tareas abiertas
                  </TableHead>
                  <TableHead num wide>
                    Personas
                  </TableHead>
                  <TableHead>
                    <span className="sr-only">Acciones</span>
                  </TableHead>
                </tr>
              </thead>
              {groups.map((g) => (
                <tbody key={g.client.id}>
                  <tr>
                    <TableGroup colSpan={4}>{g.client.name}</TableGroup>
                  </tr>
                  {g.projects.map((p) => (
                    <ProjectRow
                      key={p.id}
                      project={p}
                      justAdded={
                        p.redmineProjectId !== null && props.justAdded.has(p.redmineProjectId)
                      }
                    />
                  ))}
                </tbody>
              ))}
            </Table>
          )}
        </Section>
      )}
    </div>
  );
}

function ProjectRow(props: { project: Project; justAdded: boolean }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const { project } = props;
  const [name, setName] = useState("");
  const [asking, setAsking] = useState<"client" | "new" | "archive" | null>(null);
  const change = useMutation({
    mutationFn: async (body: { clientId?: string; archived?: boolean }) =>
      unwrap(await api.PATCH("/v1/projects/{id}", { params: { path: { id: project.id } }, body })),
    onSuccess: () => refreshCatalog(queryClient),
    onError: (error) =>
      toast(
        statusOf(error) === 422
          ? "Ese cliente está archivado. Elige otro."
          : "No se pudo guardar. Prueba otra vez.",
        true,
      ),
    onSettled: () => setAsking(null),
  });
  // Cerrado en Redmine: ya no admite horas; Forge no lo archiva solo (D149).
  const note = project.archived
    ? "archivado"
    : props.justAdded
      ? "recién dado de alta"
      : project.redmineClosed
        ? "cerrado en Redmine"
        : "";
  return (
    <TableRow selected={props.justAdded} className={cn(project.archived && "text-graphite")}>
      <TableCell>
        <span className="line-clamp-2 break-words" title={project.name}>
          {project.name}
          {note ? <Badge>{note}</Badge> : null}
        </span>
      </TableCell>
      <TableCell num wide>
        {project.openChargeCodes}
      </TableCell>
      <TableCell num wide>
        {project.members || "—"}
      </TableCell>
      <TableCell className="w-px py-0 align-middle">
        <RowMenu
          of={project.name}
          actions={
            project.archived
              ? [{ label: "Recuperar", run: () => change.mutate({ archived: false }) }]
              : [
                  { label: "Cambiar de cliente…", run: () => setAsking("client") },
                  { label: "Archivar…", run: () => setAsking("archive") },
                ]
          }
        />
        <ClientDialog
          open={asking === "new"}
          onOpenChange={(open) => !open && setAsking(null)}
          name={name}
          consequence={`${project.name} pasa a este cliente.`}
          onSaved={(client) => change.mutate({ clientId: client.id })}
        />
        <Dialog
          open={asking === "client" || asking === "archive"}
          onOpenChange={(open) => !open && setAsking(null)}
        >
          {asking === "archive" ? (
            <DialogContent
              alert
              title={`Archivar ${project.name}`}
              description="Sus tareas dejan de ofrecerse para imputar. Lo ya imputado se queda."
              footer={
                <>
                  <DialogClose asChild>
                    <Button variant="ghost">Cancelar</Button>
                  </DialogClose>
                  <Button
                    variant="danger"
                    disabled={change.isPending}
                    onClick={() => change.mutate({ archived: true })}
                  >
                    Archivar
                  </Button>
                </>
              }
            />
          ) : (
            <DialogContent
              title="Cambiar de cliente"
              description={
                <>
                  {project.name}
                  <ClosedMonthsNote />
                </>
              }
            >
              <ClientOptions
                current={project.clientId}
                onPick={(client) =>
                  client.id === project.clientId
                    ? setAsking(null)
                    : change.mutate({ clientId: client.id })
                }
                onNew={(typed) => {
                  setName(typed);
                  setAsking("new");
                }}
              />
            </DialogContent>
          )}
        </Dialog>
      </TableCell>
    </TableRow>
  );
}

/**
 * Lo que pasa con los meses cerrados al cambiar de cliente (D194). Los anteriores al lanzamiento no
 * tienen ajustes (D214): si no hay otros, nada.
 */
function ClosedMonthsNote() {
  const periods = reading(usePeriods());
  if (!periods.data?.some((p) => p.status === "closed" && !p.beforeLaunch)) return null;
  return (
    <span className="mt-2 block">
      Si este proyecto tiene gasto en meses cerrados, pasará al cliente nuevo como ajuste en el
      próximo cierre. Las horas de esos meses no se mueven.
    </span>
  );
}

/** Con más proyectos que esto, la lista lleva buscador. */
const SEARCH_FROM = 8;

/** Los de Redmine que no están por decidir. */
function OtherCandidates(props: {
  candidates: readonly Candidate[];
  outcomes: ReadonlyMap<number, CandidateOutcome>;
  onOutcome: (candidate: Candidate, outcome: CandidateOutcome | null) => void;
}) {
  const [query, setQuery] = useState("");
  const shown = [...props.candidates]
    .filter((c) => matchesCandidate(c, query))
    .sort(
      (a, b) =>
        Number(a.dismissed) - Number(b.dismissed) ||
        a.name.localeCompare(b.name, "es", { numeric: true }),
    );
  return (
    <CandidateList
      idle
      title="Otros de Redmine"
      rows={shown}
      outcomes={props.outcomes}
      onOutcome={props.onOutcome}
      tools={
        props.candidates.length >= SEARCH_FROM ? (
          <Input
            type="search"
            aria-label="Buscar proyecto de Redmine"
            value={query}
            autoComplete="off"
            placeholder="Busca por nombre o número"
            onChange={(e) => setQuery(e.target.value)}
            className="w-64 @max-xl:w-full"
          />
        ) : null
      }
    />
  );
}
