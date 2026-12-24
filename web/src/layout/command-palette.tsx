import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { unwrap } from "../api/client.ts";
import { reading } from "../api/reading.ts";
import { useApp, useCurrentMe } from "../app-context.tsx";
import {
  Command,
  CommandEmpty,
  CommandFailed,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandStatus,
  matches,
} from "../components/ui/command.tsx";
import { Dialog, DialogContent } from "../components/ui/dialog.tsx";
import { Kbd } from "../components/ui/kbd.tsx";
import { SidebarItem } from "../components/ui/sidebar.tsx";
import { listOf, madridDate } from "../locale.ts";
import { issueMeta } from "../screens/home-issues.ts";
import { periodQuery } from "../screens/projects-model.ts";
import { teamPeriodQuery } from "../screens/team-model.ts";
import { isManager, type NavGroup } from "./navigation.ts";

/**
 * Ir a cualquier sitio sin pasar por el menú (`Ctrl K`): las pantallas y, al escribir, issues,
 * proyectos y, para un manager, la semana de una persona.
 */
export function CommandPalette(props: { groups: readonly NavGroup[] }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || !(e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      setOpen((o) => !o);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <>
      <SidebarItem icon={<Search aria-hidden />} label="Buscar" hint={<Kbd>Ctrl K</Kbd>}>
        <button type="button" onClick={() => setOpen(true)} />
      </SidebarItem>
      <Dialog open={open} onOpenChange={setOpen}>
        {open ? (
          <DialogContent
            title="Buscar"
            hideTitle
            className="top-[12svh] w-[min(560px,calc(100vw-32px))] gap-0 overflow-hidden p-2"
          >
            <Results groups={props.groups} onDone={() => setOpen(false)} />
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}

function Results(props: { groups: readonly NavGroup[]; onDone: () => void }) {
  const { api } = useApp();
  const manager = isManager(useCurrentMe());
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const typing = query.trim() !== "";
  const today = madridDate(new Date());
  const month = periodQuery("month", today);
  const quarter = teamPeriodQuery("quarter", today);
  // Las mismas claves que sus pantallas: lo que ya se ha visto sale al momento.
  const issues = useQuery({
    queryKey: ["dashboards", "work-items", "team", null, null],
    queryFn: async () =>
      unwrap(await api.GET("/v1/dashboards/work-items", { params: { query: { scope: "team" } } })),
    enabled: typing,
    staleTime: 60_000,
  });
  const projects = useQuery({
    queryKey: ["dashboards", "projects", month, "cost"],
    queryFn: async () =>
      unwrap(
        await api.GET("/v1/dashboards/projects", {
          params: { query: { period: month, mode: "cost" } },
        }),
      ),
    enabled: typing,
    staleTime: 60_000,
  });
  const team = useQuery({
    queryKey: ["dashboards", "team", quarter, null, null, null],
    queryFn: async () =>
      unwrap(await api.GET("/v1/dashboards/team", { params: { query: { period: quarter } } })),
    enabled: typing && manager,
    staleTime: 60_000,
  });
  const searches = [
    { what: "las issues", query: issues },
    { what: "los proyectos", query: projects },
    { what: "las personas", query: team },
  ];
  const searching = searches.some((s) => s.query.isLoading);
  const unread = typing ? searches.filter((s) => reading<unknown>(s.query).failed) : [];
  const item = (
    key: string,
    title: string,
    meta: string | null,
    go: () => Promise<void>,
  ): ReactNode => (
    <CommandItem
      key={key}
      value={key}
      keywords={[title, meta ?? ""]}
      onSelect={() => {
        props.onDone();
        void go();
      }}
    >
      <span className="flex items-baseline gap-3">
        <span className="truncate">{title}</span>
        {meta ? <span className="type-caption ml-auto flex-none text-graphite">{meta}</span> : null}
      </span>
    </CommandItem>
  );
  return (
    <Command label="Buscar en Forge" filter={matches}>
      <CommandInput
        autoFocus
        placeholder="Una pantalla, una issue, un proyecto…"
        value={query}
        onValueChange={setQuery}
      />
      <CommandList label="Resultados" className="max-h-[50svh]">
        {searching || unread.length === 0 ? (
          <CommandEmpty>
            <CommandStatus>{searching ? "Buscando…" : "Nada con ese nombre."}</CommandStatus>
          </CommandEmpty>
        ) : null}
        <CommandGroup heading="Ir a">
          {props.groups
            .flatMap((g) => g.items)
            .map((i) => item(`nav:${i.to}`, i.label, i.countLabel, () => navigate({ to: i.to })))}
        </CommandGroup>
        {typing && issues.data ? (
          <CommandGroup heading="Issues">
            {issues.data.items.map((i) =>
              item(`issue:${i.id}`, i.title, issueMeta(i), () =>
                navigate({ to: "/work-items/$id", params: { id: i.id } }),
              ),
            )}
          </CommandGroup>
        ) : null}
        {typing && projects.data ? (
          <CommandGroup heading="Proyectos">
            {projects.data.clients.flatMap((c) =>
              c.projects.map((p) =>
                item(`project:${p.id}`, p.name, c.name, () =>
                  navigate({ to: "/projects/$id", params: { id: p.id } }),
                ),
              ),
            )}
          </CommandGroup>
        ) : null}
        {typing && team.data?.facets.persons?.length ? (
          <CommandGroup heading="La semana de">
            {team.data.facets.persons.map((p) =>
              item(`person:${p.id}`, p.name, null, () =>
                navigate({ to: "/", search: { person: p.id } }),
              ),
            )}
          </CommandGroup>
        ) : null}
        {unread.length > 0 ? (
          <CommandFailed
            what={listOf(unread.map((s) => s.what))}
            onRetry={() => {
              for (const s of unread) void s.query.refetch();
            }}
          />
        ) : null}
      </CommandList>
    </Command>
  );
}
