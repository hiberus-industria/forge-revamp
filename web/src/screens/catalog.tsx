import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { LoadFailed, PageHeader, Sheet, Sheets } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { cn } from "../lib/utils.ts";
import { madridDate, monthName } from "../locale.ts";
import { ClientsSheet, NEW_CLIENT_INPUT } from "./catalog-clients.tsx";
import { type CandidateOutcome, CandidateRow, GroupHead, ModelRow } from "./catalog-decide.tsx";
import {
  type Candidate,
  catalogHeadline,
  formatDayWithWeekday,
  isOpenCandidate,
  type ModelAlias,
  syncedAgo,
} from "./catalog-model.ts";
import { ProjectsSheet } from "./catalog-projects.tsx";
import { refreshCatalog, useCandidates, useClients } from "./catalog-queries.ts";
import { SubscriptionsSheet } from "./catalog-subscriptions.tsx";

type Tab = "clients" | "projects" | "subscriptions";
const TABS: readonly { id: Tab; label: string }[] = [
  { id: "clients", label: "Clientes" },
  { id: "projects", label: "Proyectos" },
  { id: "subscriptions", label: "Suscripciones" },
];

/** Tras «Sincronizar», se relee cada pocos segundos hasta que cambia la hora de la última pasada. */
const SYNC_POLL_MS = 4_000;
const SYNC_GIVE_UP_MS = 120_000;

/**
 * Catálogo (09 § Pantallas, visual-direction § Catálogo): primero «Por decidir» (proyectos de
 * Redmine con horas recientes y sin cliente, D148, y modelos que Forge no reconoce); debajo, «El
 * catálogo» con la última sincronización con Redmine y las pestañas Clientes, Proyectos y
 * Suscripciones.
 */
export function CatalogScreen() {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const today = madridDate(new Date());
  const month = monthName(today.month);
  const [tab, setTab] = useState<Tab>("clients");

  const aliases = useQuery({
    queryKey: ["model-aliases", "pending"],
    queryFn: async () =>
      unwrap(await api.GET("/v1/model-aliases", { params: { query: { status: "pending" } } }))
        .items,
  });
  const [sync, setSync] = useState<{ since: number; last: string | null } | null>(null);
  const candidates = useCandidates(sync ? SYNC_POLL_MS : false);
  const clients = useClients();

  // Lo decidido en esta visita se queda en su sitio, en tinta (no desaparece al refrescar).
  const [decidedAliases, setDecidedAliases] = useState<ReadonlyMap<string, ModelAlias>>(new Map());
  const [outcomes, setOutcomes] = useState<ReadonlyMap<number, CandidateOutcome>>(new Map());
  const [seen, setSeen] = useState<ReadonlyMap<number, Candidate>>(new Map());
  const setOutcome = (candidate: Candidate, outcome: CandidateOutcome | null) => {
    setSeen((m) => new Map(m).set(candidate.redmineProjectId, candidate));
    setOutcomes((m) => {
      const next = new Map(m);
      if (outcome) next.set(candidate.redmineProjectId, outcome);
      else next.delete(candidate.redmineProjectId);
      return next;
    });
  };

  const aliasRows = mergeDecided(aliases.data ?? [], decidedAliases);
  const openAliases = aliasRows.filter((a) => a.status === "pending").length;
  const candidateList = candidates.data?.items ?? [];
  const projectRows = pendingCandidates(candidateList, outcomes, seen);
  const openProjects = projectRows.filter((c) => !outcomes.has(c.redmineProjectId)).length;
  const headline = catalogHeadline(
    {
      projects: candidates.data ? openProjects : 0,
      models: aliases.data ? openAliases : 0,
    },
    month,
  );
  const activeClients = (clients.data ?? []).filter((c) => !c.archived);
  const onlyInternal = clients.data !== undefined && activeClients.every((c) => c.internal);

  const requestSync = useMutation({
    mutationFn: async () => unwrap(await api.POST("/v1/catalog/redmine-sync")),
    onSuccess: () => setSync({ since: Date.now(), last: candidates.data?.lastSyncAt ?? null }),
  });
  const lastSyncAt = candidates.data?.lastSyncAt ?? null;
  useEffect(() => {
    if (!sync) return;
    if (lastSyncAt !== sync.last) {
      setSync(null);
      void refreshCatalog(queryClient);
      return;
    }
    const left = SYNC_GIVE_UP_MS - (Date.now() - sync.since);
    const timer = setTimeout(() => setSync(null), Math.max(0, left));
    return () => clearTimeout(timer);
  }, [sync, lastSyncAt, queryClient]);

  const goToNewClient = () => {
    setTab("clients");
    requestAnimationFrame(() => {
      const input = document.getElementById(NEW_CLIENT_INPUT);
      input?.scrollIntoView({ block: "center" });
      input?.focus();
    });
  };

  const anyToDecide = projectRows.length > 0 || aliasRows.length > 0;
  const loadError = aliases.error || candidates.error;

  return (
    <>
      <PageHeader
        context={`Catálogo, ${formatDayWithWeekday(today)}`}
        title={headline.title}
        lead={headline.lead}
      />
      <Sheets>
        {loadError ? (
          <Sheet title="Por decidir">
            <LoadFailed
              what="lo que hay por decidir"
              onRetry={() => {
                void aliases.refetch();
                void candidates.refetch();
              }}
            />
          </Sheet>
        ) : anyToDecide ? (
          <Sheet title="Por decidir">
            {projectRows.length > 0 ? (
              <>
                <GroupHead
                  label="Proyectos de Redmine sin cliente"
                  aside={openProjects > 0 ? "Con horas en los últimos 60 días." : "hecho"}
                />
                {openProjects > 0 && onlyInternal ? (
                  <p className="type-caption mt-3 text-graphite">
                    Solo está el cliente interno.{" "}
                    <Button variant="link" className="text-sm" onClick={goToNewClient}>
                      Añade un cliente
                    </Button>{" "}
                    para los proyectos de fuera.
                  </p>
                ) : null}
                <ul aria-label="Proyectos de Redmine sin cliente" className="mb-6">
                  {projectRows.map((c) => (
                    <CandidateRow
                      key={c.redmineProjectId}
                      candidate={c}
                      clients={activeClients}
                      outcome={outcomes.get(c.redmineProjectId)}
                      onOutcome={(o) => setOutcome(c, o)}
                      withNote
                    />
                  ))}
                </ul>
              </>
            ) : null}
            {aliasRows.length > 0 ? (
              <>
                <GroupHead
                  label="Modelos que Forge no reconoce"
                  aside={openAliases > 0 ? `Impiden cerrar ${month}.` : "hecho"}
                  pending={openAliases > 0}
                />
                <ul aria-label="Modelos que Forge no reconoce">
                  {aliasRows.map((alias) => (
                    <ModelRow
                      key={alias.id}
                      alias={alias}
                      onDecided={(next) => setDecidedAliases((m) => new Map(m).set(next.id, next))}
                    />
                  ))}
                </ul>
              </>
            ) : null}
          </Sheet>
        ) : null}
        <section aria-labelledby="catalog-title" className="mt-6">
          <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
            <h2 id="catalog-title" className="type-figure">
              El catálogo
            </h2>
            <span className="type-caption flex items-center gap-4 text-graphite">
              <span aria-live="polite">
                {sync
                  ? "Sincronizando con Redmine…"
                  : requestSync.error
                    ? "No se pudo pedir la sincronización."
                    : syncedAgo(lastSyncAt, new Date())}
              </span>
              <Button
                disabled={!!sync || requestSync.isPending}
                onClick={() => requestSync.mutate()}
              >
                Sincronizar
              </Button>
            </span>
          </div>
          <div role="tablist" aria-label="Secciones del catálogo" className="flex">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                id={`catalog-tab-${t.id}`}
                aria-selected={tab === t.id}
                aria-controls={`catalog-panel-${t.id}`}
                onClick={() => setTab(t.id)}
                className={cn(
                  "h-11 cursor-pointer rounded-t-md px-5",
                  tab === t.id
                    ? "bg-sheet font-strong shadow-[inset_0_3px_0_var(--highlighter)]"
                    : "text-graphite",
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div role="tabpanel" id={`catalog-panel-${tab}`} aria-labelledby={`catalog-tab-${tab}`}>
            {tab === "clients" ? <ClientsSheet /> : null}
            {tab === "projects" ? (
              <ProjectsSheet
                candidates={candidateList}
                outcomes={outcomes}
                onOutcome={(id, o) => {
                  const c = candidateList.find((x) => x.redmineProjectId === id);
                  if (c) setOutcome(c, o);
                }}
                justAdded={
                  new Set([...outcomes].flatMap(([id, o]) => (o.kind === "assigned" ? [id] : [])))
                }
              />
            ) : null}
            {tab === "subscriptions" ? <SubscriptionsSheet /> : null}
          </div>
        </section>
      </Sheets>
    </>
  );
}

const mergeDecided = (
  pending: readonly ModelAlias[],
  decided: ReadonlyMap<string, ModelAlias>,
): ModelAlias[] => {
  const byId = new Map(pending.map((a) => [a.id, a]));
  for (const [id, alias] of decided) byId.set(id, alias);
  return [...byId.values()].sort((a, b) => a.raw.localeCompare(b.raw, "es"));
};

/**
 * «Por decidir»: los candidatos con horas recientes sin descartar (D148) y, en su sitio, los que se
 * han decidido desde aquí en esta visita (aunque la API ya no los devuelva como pendientes).
 */
const pendingCandidates = (
  list: readonly Candidate[],
  outcomes: ReadonlyMap<number, CandidateOutcome>,
  seen: ReadonlyMap<number, Candidate>,
): Candidate[] => {
  const byId = new Map(list.filter(isOpenCandidate).map((c) => [c.redmineProjectId, c]));
  for (const [id, outcome] of outcomes) {
    const c = seen.get(id);
    // Lo dado de alta desde la lista de los demás no estaba por decidir: no aparece aquí.
    if (c && isOpenCandidate(c) && outcome) byId.set(id, c);
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, "es", { numeric: true }));
};
