// Catálogo › Proyectos (visual-direction § Catálogo): agrupados por cliente, tipo libro mayor, con
// tareas abiertas y personas; cambiar cliente y archivar (D147). Debajo, plegados, los proyectos de
// Redmine que no están por decidir: sin horas recientes o descartados (D148), para dar de alta,
// descartar o recuperar.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { Empty, INSET, LoadFailed, Loading, Section } from "../components/page.tsx";
import { RowMenu } from "../components/row-menu.tsx";
import { Button } from "../components/ui/button.tsx";
import { Input } from "../components/ui/input.tsx";
import { NativeSelect } from "../components/ui/native-select.tsx";
import { Table, TableCell, TableGroup, TableHead, TableRow } from "../components/ui/table.tsx";
import { cn } from "../lib/utils.ts";
import { type CandidateOutcome, CandidateRow, DecisionRows } from "./catalog-decide.tsx";
import {
  type Candidate,
  type Client,
  isOpenCandidate,
  matchesCandidate,
  type Project,
  projectGroups,
} from "./catalog-model.ts";
import { refreshCatalog, statusOf, useClients, useProjects } from "./catalog-queries.ts";

export function ProjectsSection(props: {
  candidates: readonly Candidate[];
  outcomes: ReadonlyMap<number, CandidateOutcome>;
  onOutcome: (id: number, outcome: CandidateOutcome | null) => void;
  justAdded: ReadonlySet<number>;
}) {
  const clients = useClients();
  const projects = useProjects();
  const groups = projectGroups(clients.data ?? [], projects.data ?? []);
  const active = (clients.data ?? []).filter((c) => !c.archived);
  // Los demás: ni por decidir ni decididos en esta visita desde «Por decidir», donde se quedan.
  const others = props.candidates.filter(
    (c) => !isOpenCandidate(c) && !props.outcomes.has(c.redmineProjectId),
  );

  return (
    <div className="flex flex-col gap-6">
      <Section flush title="Proyectos">
        {clients.error || projects.error ? (
          <div className={cn(INSET, "pb-3")}>
            <LoadFailed
              what="los proyectos"
              onRetry={() => {
                void clients.refetch();
                void projects.refetch();
              }}
            />
          </div>
        ) : groups.length === 0 ? (
          <div className={cn(INSET, "pb-3")}>
            {projects.isPending ? (
              <Loading />
            ) : (
              <Empty message="Aún no hay proyectos: dales cliente en «Por decidir»." />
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
                    clients={active}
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
      <OtherCandidates
        candidates={others}
        clients={active}
        outcomes={props.outcomes}
        onOutcome={props.onOutcome}
      />
    </div>
  );
}

function ProjectRow(props: { project: Project; clients: readonly Client[]; justAdded: boolean }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const { project } = props;
  const [mode, setMode] = useState<"view" | "client" | "archive">("view");
  const [clientId, setClientId] = useState(project.clientId);
  const change = useMutation({
    mutationFn: async (body: { clientId?: string; archived?: boolean }) =>
      unwrap(await api.PATCH("/v1/projects/{id}", { params: { path: { id: project.id } }, body })),
    onSuccess: () => {
      setMode("view");
      void refreshCatalog(queryClient);
    },
  });
  const edit = (next: "client" | "archive") => {
    change.reset();
    setClientId(project.clientId);
    setMode(next);
  };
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
      <TableCell colSpan={mode === "view" ? 1 : 4}>
        <span className="break-words">{project.name}</span>
        {note ? <span className="type-caption text-graphite"> {note}</span> : null}
        {mode === "client" ? (
          <form
            className="mt-2 flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              change.mutate({ clientId });
            }}
          >
            <NativeSelect
              aria-label={`Cliente de ${project.name}`}
              className="max-w-80 flex-[1_1_200px]"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              options={props.clients.map((c) => ({ value: c.id, label: c.name }))}
            />
            <Button type="submit" disabled={change.isPending || clientId === project.clientId}>
              Cambiar cliente
            </Button>
            <Button variant="ghost" onClick={() => setMode("view")}>
              Cancelar
            </Button>
          </form>
        ) : null}
        {mode === "archive" ? (
          <span className="mt-2 flex flex-wrap items-center gap-2">
            <span className="type-caption basis-full text-graphite">
              Sus tareas dejan de ofrecerse para imputar; lo imputado se queda.
            </span>
            <Button
              variant="danger"
              disabled={change.isPending}
              onClick={() => change.mutate({ archived: true })}
            >
              Archivar
            </Button>
            <Button variant="ghost" onClick={() => setMode("view")}>
              Cancelar
            </Button>
          </span>
        ) : null}
        {change.error ? (
          <span role="alert" className="type-caption block text-red-pencil">
            {statusOf(change.error) === 422
              ? "Ese cliente está archivado. Elige otro."
              : "No se pudo guardar. Prueba otra vez."}
          </span>
        ) : null}
      </TableCell>
      {mode === "view" ? (
        <>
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
                      { label: "Cambiar cliente", run: () => edit("client") },
                      { label: "Archivar", run: () => edit("archive") },
                    ]
              }
            />
          </TableCell>
        </>
      ) : null}
    </TableRow>
  );
}

/** Los proyectos de Redmine que no están por decidir, plegados y con buscador. */
function OtherCandidates(props: {
  candidates: readonly Candidate[];
  clients: readonly Client[];
  outcomes: ReadonlyMap<number, CandidateOutcome>;
  onOutcome: (id: number, outcome: CandidateOutcome | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  if (props.candidates.length === 0) return null;
  const shown = [...props.candidates]
    .filter((c) => matchesCandidate(c, query))
    .sort(
      (a, b) =>
        Number(a.dismissed) - Number(b.dismissed) ||
        a.name.localeCompare(b.name, "es", { numeric: true }),
    );

  return (
    <Section
      flush
      title="Otros de Redmine"
      aside={
        <Button aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? "Ocultar" : `Ver ${props.candidates.length}`}
        </Button>
      }
    >
      {open ? (
        <>
          <div className={cn(INSET, "pb-3")}>
            <Input
              type="search"
              aria-label="Buscar proyecto de Redmine"
              value={query}
              autoComplete="off"
              placeholder="Busca por nombre o número"
              onChange={(e) => setQuery(e.target.value)}
              className="max-w-[420px]"
            />
          </div>
          {shown.length === 0 ? (
            <p className={cn(INSET, "pb-3 text-graphite")}>Nada coincide.</p>
          ) : (
            <DecisionRows label="Otros proyectos de Redmine">
              {shown.map((c) => (
                <CandidateRow
                  key={c.redmineProjectId}
                  candidate={c}
                  clients={props.clients}
                  outcome={props.outcomes.get(c.redmineProjectId)}
                  onOutcome={(o) => props.onOutcome(c.redmineProjectId, o)}
                  keep={false}
                />
              ))}
            </DecisionRows>
          )}
        </>
      ) : null}
    </Section>
  );
}
