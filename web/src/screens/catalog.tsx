import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { unwrap } from "../api/client.ts";
import { reading } from "../api/reading.ts";
import { useApp } from "../app-context.tsx";
import { INSET, LoadFailed, Loading, PageHeader, Section } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs.tsx";
import { cn } from "../lib/utils.ts";
import { ClientsSection } from "./catalog-clients.tsx";
import { CandidateList, type CandidateOutcome, ModelList } from "./catalog-decide.tsx";
import {
  blockedPeriod,
  type Candidate,
  catalogHeadline,
  isOpenCandidate,
  type ModelAlias,
  monthBlockedByModels,
  syncedAgo,
} from "./catalog-model.ts";
import { ProjectsSection } from "./catalog-projects.tsx";
import { refreshCatalog, useCandidates, useClients } from "./catalog-queries.ts";
import { SubscriptionsSection } from "./catalog-subscriptions.tsx";
import { todayIso } from "./period-close-model.ts";
import { useChecklist, usePeriods } from "./period-queries.ts";

type Tab = "decide" | "clients" | "projects" | "subscriptions";

const MODELS_TITLE = "Modelos que Forge no reconoce";
const CANDIDATES_TITLE = "Proyectos de Redmine sin cliente";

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
  const periods = reading(usePeriods());
  const checklist = reading(useChecklist(periods.data ? blockedPeriod(periods.data) : null));
  const blockedMonth = monthBlockedByModels(periods.data, checklist.data, todayIso());
  const [chosen, setTab] = useState<Tab | null>(null);

  const aliases = useQuery({
    queryKey: ["model-aliases", "pending"],
    queryFn: async () =>
      unwrap(await api.GET("/v1/model-aliases", { params: { query: { status: "pending" } } }))
        .items,
  });
  const [sync, setSync] = useState<{ since: number; last: string | null } | null>(null);
  const candidates = useCandidates(sync ? SYNC_POLL_MS : false);
  // Los ofrece el diálogo de asignar: se piden al entrar para que abra con ellos.
  useClients();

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

  const models = reading(aliases);
  const redmine = reading(candidates);
  const aliasRows = mergeDecided(models.data ?? [], decidedAliases);
  const openAliases = aliasRows.filter((a) => a.status === "pending").length;
  const candidateList = redmine.data?.items ?? [];
  const projectRows = pendingCandidates(candidateList, outcomes, seen);
  const openProjects = projectRows.filter((c) => !outcomes.has(c.redmineProjectId)).length;
  // Con una de las dos sin leer no se sabe cuánto queda: ni titular ni contador (D220).
  const loaded = models.data !== undefined && redmine.data !== undefined;
  const loadFailed = models.failed || redmine.failed;
  const waiting = loaded ? openProjects + openAliases : 0;

  const requestSync = useMutation({
    mutationFn: async () => unwrap(await api.POST("/v1/catalog/redmine-sync")),
    onSuccess: () => setSync({ since: Date.now(), last: redmine.data?.lastSyncAt ?? null }),
  });
  const lastSyncAt = redmine.data?.lastSyncAt ?? null;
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

  // Lo decidido en esta visita sigue en su pestaña aunque ya no quede nada por decidir.
  const decide = projectRows.length > 0 || aliasRows.length > 0;
  const tab = chosen ?? (loaded && !decide ? "clients" : "decide");
  const inset = (children: ReactNode) => <div className={cn(INSET, "pb-5")}>{children}</div>;

  return (
    <>
      <PageHeader
        title={
          loadFailed
            ? "Catálogo"
            : loaded
              ? catalogHeadline({ projects: openProjects, models: openAliases })
              : null
        }
        lead={
          sync
            ? "Sincronizando con Redmine…"
            : requestSync.error
              ? "No se pudo pedir la sincronización."
              : redmine.data
                ? `${syncedAgo(lastSyncAt, new Date())}.`
                : null
        }
        actions={
          <Button disabled={!!sync || requestSync.isPending} onClick={() => requestSync.mutate()}>
            <RefreshCw aria-hidden />
            <span className="max-md:sr-only">Sincronizar</span>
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
        <TabsContent value="decide" className="flex flex-col gap-5">
          {!loaded && !loadFailed ? (
            <Section flush title="Por decidir">
              {inset(<Loading />)}
            </Section>
          ) : loaded && !decide ? (
            <Section flush title="Por decidir">
              {inset(<p className="text-graphite">Nada espera una decisión.</p>)}
            </Section>
          ) : null}
          {models.failed ? (
            <Section flush title={MODELS_TITLE}>
              {inset(<LoadFailed what="los modelos" onRetry={() => void aliases.refetch()} />)}
            </Section>
          ) : aliasRows.length > 0 ? (
            <ModelList
              title={MODELS_TITLE}
              note={
                blockedMonth ? (
                  <span className="text-red-pencil">Impiden cerrar {blockedMonth}</span>
                ) : null
              }
              rows={aliasRows}
              onDecided={(next) => setDecidedAliases((m) => new Map(m).set(next.id, next))}
            />
          ) : null}
          {redmine.failed ? (
            <Section flush title={CANDIDATES_TITLE}>
              {inset(
                <LoadFailed
                  what="los proyectos de Redmine"
                  onRetry={() => void candidates.refetch()}
                />,
              )}
            </Section>
          ) : projectRows.length > 0 ? (
            <CandidateList
              title={CANDIDATES_TITLE}
              rows={projectRows}
              outcomes={outcomes}
              onOutcome={setOutcome}
            />
          ) : null}
        </TabsContent>
        <TabsContent value="clients">
          <ClientsSection />
        </TabsContent>
        <TabsContent value="projects">
          <ProjectsSection
            candidates={candidateList}
            outcomes={outcomes}
            onOutcome={setOutcome}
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
