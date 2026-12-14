// Catálogo › Proyectos (visual-direction § Catálogo): agrupados por cliente, tipo libro mayor, con
// tareas abiertas y personas; cambiar cliente y archivar (D147). Debajo, plegados, los proyectos de
// Redmine que no están por decidir: sin horas recientes o descartados (D148), para dar de alta,
// descartar o recuperar.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { EmptyState, LoadFailed } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { cn } from "../lib/utils.ts";
import { TD, TH } from "./catalog-clients.tsx";
import { type CandidateOutcome, CandidateRow, GroupHead } from "./catalog-decide.tsx";
import {
  type Candidate,
  type Client,
  isOpenCandidate,
  matchesCandidate,
  type Project,
  projectCount,
  projectGroups,
} from "./catalog-model.ts";
import { refreshCatalog, statusOf, useClients, useProjects } from "./catalog-queries.ts";

const SECONDARY = "@max-[760px]:hidden";

export function ProjectsSheet(props: {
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
    <section
      aria-label="Proyectos"
      className="min-w-0 rounded-md rounded-tl-none bg-sheet px-7 py-6 @max-[760px]:px-4 @max-[760px]:py-5"
    >
      {clients.error || projects.error ? (
        <LoadFailed
          what="los proyectos"
          onRetry={() => {
            void clients.refetch();
            void projects.refetch();
          }}
        />
      ) : groups.length === 0 ? (
        projects.isPending ? null : (
          <EmptyState
            message="Aún no hay proyectos en el catálogo."
            why="Dales cliente en «Por decidir» o desde los proyectos de Redmine de abajo."
          />
        )
      ) : (
        <table
          aria-label="Proyectos"
          className="w-full border-collapse [&>tbody:last-child>tr:last-child>td]:border-b-0"
        >
          <thead>
            <tr>
              <th scope="col" className={TH}>
                Proyecto
              </th>
              <th scope="col" className={cn(TH, SECONDARY, "w-[136px] text-right")}>
                Tareas abiertas
              </th>
              <th scope="col" className={cn(TH, SECONDARY, "w-[96px] text-right")}>
                Personas
              </th>
              <th scope="col" className={cn(TH, "pr-0")}>
                <span className="sr-only">Acciones</span>
              </th>
            </tr>
          </thead>
          {groups.map((g) => (
            <tbody key={g.client.id}>
              <tr>
                <th scope="colgroup" colSpan={4} className="pt-4 text-left font-normal">
                  <GroupHead label={g.client.name} aside={projectCount(g.projects)} />
                </th>
              </tr>
              {g.projects.map((p) => (
                <ProjectRow
                  key={p.id}
                  project={p}
                  clients={active}
                  justAdded={p.redmineProjectId !== null && props.justAdded.has(p.redmineProjectId)}
                />
              ))}
            </tbody>
          ))}
        </table>
      )}
      <OtherCandidates
        candidates={others}
        clients={active}
        outcomes={props.outcomes}
        onOutcome={props.onOutcome}
      />
    </section>
  );
}

function ProjectRow(props: { project: Project; clients: readonly Client[]; justAdded: boolean }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const { project } = props;
  const id = useId();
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
  // Cerrado en Redmine: ya no admite horas; Forge no lo archiva solo (D149).
  const note = project.archived
    ? "archivado"
    : props.justAdded
      ? "recién dado de alta"
      : project.redmineClosed
        ? "cerrado en Redmine"
        : "";

  return (
    <>
      <tr
        className={cn(
          props.justAdded && "bg-highlighter-soft",
          project.archived && "text-graphite",
        )}
      >
        <td className={TD}>
          <span className={project.archived ? undefined : "font-strong"}>{project.name}</span>
          {note ? <span className="type-caption text-graphite"> {note}</span> : null}
        </td>
        <td className={cn(TD, SECONDARY, "num text-right")}>{project.openChargeCodes}</td>
        <td className={cn(TD, SECONDARY, "num text-right")}>{project.members || "—"}</td>
        <td className={cn(TD, "text-right whitespace-nowrap")}>
          <span className="inline-flex gap-4">
            {mode !== "view" ? null : project.archived ? (
              <Button variant="link" onClick={() => change.mutate({ archived: false })}>
                Recuperar
              </Button>
            ) : (
              <>
                <Button
                  variant="link"
                  onClick={() => {
                    change.reset();
                    setClientId(project.clientId);
                    setMode("client");
                  }}
                >
                  Cambiar cliente
                </Button>
                <Button
                  variant="link"
                  onClick={() => {
                    change.reset();
                    setMode("archive");
                  }}
                >
                  Archivar
                </Button>
              </>
            )}
          </span>
        </td>
      </tr>
      {mode === "client" ? (
        <tr>
          <td colSpan={4} className={TD}>
            <form
              className="flex flex-wrap items-center gap-x-3 gap-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                change.mutate({ clientId });
              }}
            >
              <label htmlFor={`${id}-client`} className="sr-only">
                Cliente de {project.name}
              </label>
              <select
                id={`${id}-client`}
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                className="h-10 min-w-0 flex-[0_1_320px] rounded-md bg-paper px-3 shadow-[inset_0_0_0_1px_var(--rule)] @max-[760px]:flex-[1_1_100%]"
              >
                {props.clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <Button type="submit" disabled={change.isPending || clientId === project.clientId}>
                Cambiar cliente
              </Button>
              <Button type="button" variant="link" onClick={() => setMode("view")}>
                Cancelar
              </Button>
            </form>
          </td>
        </tr>
      ) : null}
      {mode === "archive" ? (
        <tr>
          <td colSpan={4} className={TD}>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className="type-caption min-w-0 flex-1">
                Sus tareas dejan de ofrecerse para imputar y no se sincroniza; lo imputado se queda.
              </span>
              <Button
                variant="danger"
                disabled={change.isPending}
                onClick={() => change.mutate({ archived: true })}
              >
                Archivar
              </Button>
              <Button variant="link" onClick={() => setMode("view")}>
                Cancelar
              </Button>
            </div>
          </td>
        </tr>
      ) : null}
      {change.error ? (
        <tr>
          <td colSpan={4} role="alert" className="type-caption py-2 text-red-pencil">
            {statusOf(change.error) === 422
              ? "Ese cliente está archivado. Elige otro."
              : "No se pudo guardar. Prueba otra vez."}
          </td>
        </tr>
      ) : null}
    </>
  );
}

/** Los proyectos de Redmine que no están por decidir, plegados y con buscador. */
function OtherCandidates(props: {
  candidates: readonly Candidate[];
  clients: readonly Client[];
  outcomes: ReadonlyMap<number, CandidateOutcome>;
  onOutcome: (id: number, outcome: CandidateOutcome | null) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  if (props.candidates.length === 0) return null;
  const dismissed = props.candidates.filter((c) => c.dismissed).length;
  const rest = props.candidates.length - dismissed;
  const summary = [
    rest > 0 ? `${rest} sin horas recientes` : "",
    dismissed > 0 ? `${dismissed} descartado${dismissed === 1 ? "" : "s"}` : "",
  ]
    .filter(Boolean)
    .join(", ");
  const shown = [...props.candidates]
    .filter((c) => matchesCandidate(c, query))
    .sort(
      (a, b) =>
        Number(a.dismissed) - Number(b.dismissed) ||
        a.name.localeCompare(b.name, "es", { numeric: true }),
    );

  return (
    <div className="mt-8">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 border-b border-ink py-2">
        <h3 className="text-sm leading-5 font-strong">
          Otros proyectos de Redmine <span className="font-normal text-graphite">{summary}</span>
        </h3>
        <Button
          variant="link"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? "Ocultar" : "Ver"}
        </Button>
      </div>
      {open ? (
        <div id={`${id}-list`}>
          <p className="type-caption mt-3 text-graphite">
            Solo cuentan como por decidir los que tienen horas de alguien de Forge en los últimos 60
            días.
          </p>
          <label htmlFor={`${id}-q`} className="sr-only">
            Buscar proyecto de Redmine
          </label>
          <input
            id={`${id}-q`}
            type="search"
            value={query}
            autoComplete="off"
            placeholder="Busca por nombre o número"
            onChange={(e) => setQuery(e.target.value)}
            className="mt-3 h-10 w-full max-w-[420px] rounded-md bg-paper px-3 shadow-[inset_0_0_0_1px_var(--rule)]"
          />
          {shown.length === 0 ? (
            <p className="mt-4 text-graphite">Ninguno coincide con «{query.trim()}».</p>
          ) : (
            <ul aria-label="Otros proyectos de Redmine" className="mt-2">
              {shown.map((c) => (
                <CandidateRow
                  key={c.redmineProjectId}
                  candidate={c}
                  clients={props.clients}
                  outcome={props.outcomes.get(c.redmineProjectId)}
                  onOutcome={(o) => props.onOutcome(c.redmineProjectId, o)}
                  withNote={false}
                />
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
