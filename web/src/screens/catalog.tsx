import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { INSET, LoadFailed, Loading, PageHeader, Section } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs.tsx";
import { cn } from "../lib/utils.ts";
import { madridDate, monthName } from "../locale.ts";
import { ClientsSection, NEW_CLIENT_INPUT } from "./catalog-clients.tsx";
import { type CandidateOutcome, CandidateRow, DecisionRows, ModelRow } from "./catalog-decide.tsx";
import {
  type Candidate,
  catalogHeadline,
  isOpenCandidate,
  type ModelAlias,
  syncedAgo,
} from "./catalog-model.ts";
import { ProjectsSection } from "./catalog-projects.tsx";
import { refreshCatalog, useCandidates, useClients } from "./catalog-queries.ts";
import { SubscriptionsSection } from "./catalog-subscriptions.tsx";

type Tab = "decide" | "clients" | "projects" | "subscriptions";

/** Tras «Sincronizar», se relee cada pocos segundos hasta que cambia la hora de la última pasada. */
const SYNC_POLL_MS = 4_000;
const SYNC_GIVE_UP_MS = 120_000;

/**
 * Catálogo (09 § Pantallas, visual-direction § Catálogo): en pestañas, lo que espera una decisión
 * (proyectos de Redmine con horas recientes y sin cliente, D148, y modelos que Forge no reconoce) y
 * el catálogo: clientes, proyectos y suscripciones.
 */
export function CatalogScreen() {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const month = monthName(madridDate(new Date()).month);
  const [chosen, setTab] = useState<Tab | null>(null);

  const aliases = useQuery({
    queryKey: ["model-aliases", "pending"],
    queryFn: async () =>
      unwrap(await api.GET("/v1/model-aliases", { params: { query: { status: "pending" } } }))
        .items,
  });
  const [sync, setSync] = useState<{ since: number; last: string | null } | null>(null);
  const candidates = useCandidates(sync ? SYNC_POLL_MS : false);
  const clients = useClients();

  // Lo decidido en esta visita se queda en su sitio, subrayado (no desaparece al refrescar).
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
  const headline = catalogHeadline({
    projects: candidates.data ? openProjects : 0,
    models: aliases.data ? openAliases : 0,
  });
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

  const waiting = openProjects + openAliases;
  // Lo decidido en esta visita sigue en su pestaña aunque ya no quede nada por decidir.
  const decide = projectRows.length > 0 || aliasRows.length > 0;
  const loadError = aliases.error || candidates.error;
  const loaded = aliases.data !== undefined && candidates.data !== undefined;
  const tab = chosen ?? (loaded && !decide ? "clients" : "decide");
  const inset = (children: ReactNode) => <div className={cn(INSET, "pb-3")}>{children}</div>;

  return (
    <>
      <PageHeader
        context={
          <span aria-live="polite">
            {sync
              ? "Sincronizando con Redmine…"
              : requestSync.error
                ? "No se pudo pedir la sincronización"
                : syncedAgo(lastSyncAt, new Date())}
          </span>
        }
        title={headline}
        actions={
          <Button disabled={!!sync || requestSync.isPending} onClick={() => requestSync.mutate()}>
            <RefreshCw aria-hidden />
            Sincronizar
          </Button>
        }
      />
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
        <TabsList aria-label="Secciones del catálogo">
          <TabsTrigger value="decide">
            Por decidir
            {waiting > 0 ? (
              <span className="type-caption font-strong text-red-pencil">{waiting}</span>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="clients">Clientes</TabsTrigger>
          <TabsTrigger value="projects">Proyectos</TabsTrigger>
          <TabsTrigger value="subscriptions">Suscripciones</TabsTrigger>
        </TabsList>
        <TabsContent value="decide" className="flex flex-col gap-6">
          {loadError || !loaded ? (
            <Section flush title="Por decidir">
              {inset(
                loadError ? (
                  <LoadFailed
                    what="las decisiones pendientes"
                    onRetry={() => {
                      void aliases.refetch();
                      void candidates.refetch();
                    }}
                  />
                ) : (
                  <Loading />
                ),
              )}
            </Section>
          ) : decide ? null : (
            <Section flush title="Por decidir">
              {inset(<p className="text-graphite">Nada espera una decisión.</p>)}
            </Section>
          )}
          {aliasRows.length > 0 ? (
            <Section
              flush
              title="Modelos que Forge no reconoce"
              aside={
                openAliases > 0 ? (
                  <span className="text-red-pencil">Impiden cerrar {month}</span>
                ) : null
              }
            >
              <DecisionRows label="Modelos que Forge no reconoce">
                {aliasRows.map((alias) => (
                  <ModelRow
                    key={alias.id}
                    alias={alias}
                    onDecided={(next) => setDecidedAliases((m) => new Map(m).set(next.id, next))}
                  />
                ))}
              </DecisionRows>
            </Section>
          ) : null}
          {projectRows.length > 0 ? (
            <Section
              flush
              title="Proyectos de Redmine sin cliente"
              aside={
                openProjects > 0 && onlyInternal ? (
                  <Button variant="link" className="type-caption" onClick={goToNewClient}>
                    Añadir un cliente
                  </Button>
                ) : null
              }
            >
              <DecisionRows label="Proyectos de Redmine sin cliente">
                {projectRows.map((c) => (
                  <CandidateRow
                    key={c.redmineProjectId}
                    candidate={c}
                    clients={activeClients}
                    outcome={outcomes.get(c.redmineProjectId)}
                    onOutcome={(o) => setOutcome(c, o)}
                    keep
                  />
                ))}
              </DecisionRows>
            </Section>
          ) : null}
        </TabsContent>
        <TabsContent value="clients">
          <ClientsSection />
        </TabsContent>
        <TabsContent value="projects">
          <ProjectsSection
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
        </TabsContent>
        <TabsContent value="subscriptions">
          <SubscriptionsSection />
        </TabsContent>
      </Tabs>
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
