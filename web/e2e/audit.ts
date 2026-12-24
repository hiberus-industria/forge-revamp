// Auditoría visual de la SPA (DESIGN.md) contra `make dev` con los datos de `make demo`: recorre cada
// pantalla y estado en varios anchos, en claro y en oscuro, guarda una captura y mide lo que se puede
// medir (desbordes, textos solapados o cortados, contraste, escala tipográfica, objetivos táctiles,
// altura del titular y errores de consola). Sale con código 1 si hay fallos.
//
//   node e2e/audit.ts [filtro de estado] [ancho,ancho…] [light,dark]
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "@playwright/test";
import { api, madridDay, NON_MANAGER, token, toolStatus, USER } from "./seed.ts";

const WEB = process.env.FORGE_E2E_WEB ?? "http://localhost:5173";
const OUT = process.env.FORGE_AUDIT_DIR ?? join(import.meta.dirname, ".audit");
const [only = "", widths = "360,390,768,1024,1280,1440,1920", schemes = "light,dark"] =
  process.argv.slice(2);
/** En oscuro basta con los dos extremos de uso: móvil y portátil. */
const DARK_WIDTHS = new Set([390, 1440]);

export interface Finding {
  readonly state: string;
  readonly view: string;
  readonly rule: string;
  readonly detail: string;
}
interface State {
  readonly name: string;
  readonly path: string;
  readonly user?: typeof USER | typeof NON_MANAGER;
  /** Lo que se contesta desde el navegador porque el entorno local no lo tiene. */
  readonly answers?: Readonly<Record<string, unknown>>;
  /** Lo que hay que hacer en la pantalla antes de medir. */
  readonly act?: (page: Page) => Promise<void>;
}

/** En local no hay Redmine, así que tampoco hay clave que quitar. */
const KEY = {
  login: "marta.ibanez",
  last4: "9f3c",
  invalid: false,
  updatedAt: "2026-12-01T08:00:00Z",
  lastExportAt: "2026-12-16T16:05:00Z",
};

/** Con un mes cerrado, «Cambiar de cliente» avisa del ajuste (D194). */
const CLOSED_MONTH = {
  period: "2026-11",
  status: "closed",
  snapshotVersion: 1,
  closedAt: "2026-12-02T09:00:00Z",
  closedBy: "Marta",
  reopenedAt: null,
  reopenedBy: null,
  reopenReason: null,
  target: "2026-12-02",
  closeBlockedBy: null,
  beforeLaunch: false,
};

/** El mismo mes, anterior al lanzamiento: solo lectura (D214). Lo que cuesta sale de `from`. */
const closedBeforeLaunch = (from: object) => {
  const month = { ...CLOSED_MONTH, beforeLaunch: true };
  return {
    "/v1/periods": { items: [month] },
    "/v1/periods/2026-11/checklist": { ...from, ...month, people: [], warnings: [] },
  };
};

/** Proyectos con uno de esos meses en el periodo: sin gasto por día (D214). */
const withoutDays = <T extends { clients: { projects: object[] }[] }>(dashboard: T) => ({
  "/v1/dashboards/projects": {
    ...dashboard,
    withDays: false,
    clients: dashboard.clients.map((c) => ({
      ...c,
      projects: c.projects.map((p) => ({ ...p, days: [] })),
    })),
  },
});

/** Uno que nunca se ha conectado y otro recién añadido (D172). */
const NEW_DEVICES = [
  { label: "HIB-LT-04512", createdAt: "2026-12-01T08:00:00Z", connection: "offline" },
  { label: "HIB-LT-04513", createdAt: new Date().toISOString(), connection: "online" },
].map((d, i) => ({
  ...d,
  id: `0193e2e0-0000-7000-8000-00000000076${i}`,
  os: "linux",
  arch: "amd64",
  status: null,
}));

/** Un dispositivo con una herramienta en cada estado y motivo (11 § 7), y otro con un Forge anterior. */
const TOOL_DEVICES = (() => {
  const since = new Date(Date.now() - 50 * 3_600_000).toISOString();
  const used = new Date(Date.now() - 52 * 3_600_000).toISOString();
  const silent = { state: "no_telemetry", since } as const;
  const missing = { state: "missing_calls", since } as const;
  // De otro mes: se dice cuál.
  const old = new Date(Date.now() - 70 * 86_400_000).toISOString();
  const tools = [
    toolStatus("copilot_cli", "1.0.71", { ...silent, reason: "sessions_without_signals" }),
    toolStatus("opencode", "2.5.0", { ...silent, reason: "config_missing" }),
    toolStatus("claude_code", "2.2.0", { ...missing, reason: "no_tokens" }),
    toolStatus("copilot_vscode", "1.128.0", { ...missing, reason: "sequence_gaps" }),
    toolStatus("codex", "0.151.0", { lastUseAt: used }),
  ];
  const rest = [
    toolStatus("claude_code", "2.1.341", { ...silent, reason: "managed" }),
    toolStatus("copilot_vscode", "1.128.0", { ...silent, reason: "other_destination" }),
    toolStatus("copilot_cli", "1.0.71"),
    toolStatus("codex", "0.151.0"),
    toolStatus("opencode", "2.4.6", { lastUseAt: old }),
  ];
  return [
    // Sin conexión y sin contar por eso (D172), pero con herramientas que no llegan.
    { label: "HIB-LT-04512 (Ubuntu en WSL)", os: "wsl", cliVersion: "0.7.0", tools, covered: true },
    { label: "Portátil de casa", os: "darwin", cliVersion: "0.7.0", tools: rest },
    { label: "HIB-LT-04377", os: "windows", cliVersion: "0.3.2", tools: [] },
  ].map(({ label, os, cliVersion, tools, covered }, i) => ({
    id: `0193e2e0-0000-7000-8000-00000000078${i}`,
    label,
    os,
    arch: "amd64",
    createdAt: "2026-10-01T08:00:00Z",
    connection: covered ? "covered" : "online",
    status: {
      at: covered ? since : new Date().toISOString(),
      cliVersion,
      tools: tools.map((t) => ({ ...t, diaryDaysLeft: t.reason === "no_tokens" ? 28 : null })),
      discardedChannels: [],
    },
  }));
})();

/** Lo que Cierre de mes avisa bajo una persona: una herramienta en dos dispositivos, varias y uno sin conexión (11 § 8). */
const closeWarnings = (people: readonly { personId: string; name: string }[], month = "") =>
  (
    [
      [0, "no_telemetry", "claude_code"],
      [0, "no_telemetry", "claude_code"],
      [1, "missing_calls", "codex"],
      [1, "missing_calls", "opencode"],
      [2, "offline", null],
      [2, "no_telemetry", "copilot_vscode"],
    ] as const
  ).flatMap(([who, kind, toolKind], i) => {
    const person = people[who];
    if (!person) return [];
    return {
      personId: person.personId,
      personName: person.name,
      deviceLabel: "HIB-LT-04512 (Ubuntu en WSL)",
      kind,
      toolKind,
      since: `${month}-${17 + i}T08:00:00Z`,
    };
  });

/** Salud sin nada más urgente que unos usos rechazados (D218), con varios motivos. */
const onlyRejected = (health: { server: { sweeps: object[] } }) => ({
  ...health,
  counter: 0,
  tools: [],
  chargeCodeIssues: [],
  server: {
    ...health.server,
    failedJobs: [],
    sweeps: health.server.sweeps.map((s) => ({ ...s, late: false })),
  },
  devices: [
    {
      id: "0193e2e0-0000-7000-8000-000000000770",
      label: "HIB-LT-04512 (Ubuntu en WSL)",
      os: "wsl",
      personName: "Lucía Fernández-Villaverde",
      lastSeenAt: new Date().toISOString(),
      problems: [
        {
          kind: "rejected",
          usages: [
            { toolKind: "claude_code", reason: "clock", count: 1212 },
            { toolKind: "copilot_vscode", reason: "immutable_changed", count: 3 },
            { toolKind: "opencode", reason: "http_413", count: 1 },
          ],
        },
      ],
    },
  ],
});

const states = async (): Promise<State[]> => {
  const t = await token(USER);
  const get = async <T>(path: string) => (await api(path, { token: t })) as T;
  const team = await get<{
    items: { id: string; type: string | null; delivered: boolean; expensive: boolean }[];
  }>("/v1/dashboards/work-items?scope=team");
  const home = await get<{ pending: { unconfirmed: string[] } }>("/v1/dashboards/home");
  const find = (test: (i: (typeof team.items)[number]) => boolean) =>
    (team.items.find(test) ?? team.items[0])?.id ?? "none";
  const projects = await get<{ clients: { projects: { id: string }[] }[] }>(
    "/v1/dashboards/projects",
  );
  const health = await get<{ server: { sweeps: object[] } }>("/v1/admin/health");
  const me = await get<{ onboarding: { steps: object } }>("/v1/me");
  /** El mes que abre Cierre de mes: el abierto más antiguo. */
  const { items: periods } = await get<{ items: { period: string; status: string }[] }>(
    "/v1/periods",
  );
  const month = periods
    .filter((p) => p.status === "open")
    .map((p) => p.period)
    .sort()[0];
  const checklist = `/v1/periods/${month}/checklist`;
  const closing = await get<{ people: { personId: string; name: string }[] }>(checklist);
  const project = projects.clients[0]?.projects[0]?.id ?? "none";
  const day = (n: number) => madridDay(new Date(Date.now() + n * 86_400_000));
  const { days } = await get<{ days: { day: string; export: string }[] }>(
    `/v1/me/timesheets?from=${day(-45)}&to=${day(0)}`,
  );
  const exported = (status: string) => days.findLast((d) => d.export === status)?.day ?? day(0);
  const people = await get<{ facets: { persons: { id: string; name: string }[] | null } }>(
    "/v1/dashboards/team",
  );
  const other = people.facets.persons?.find((p) => p.name.startsWith("Lucía"))?.id;
  const tab = (name: string) => (page: Page) => page.getByRole("tab", { name }).click();
  const step = (name: string) => (page: Page) =>
    page.getByRole("navigation", { name: "Primeros pasos" }).getByRole("button", { name }).click();
  /** Con poco ancho, los filtros van a un panel tras un botón; si no, cada uno en su menú. */
  const openFilters = async (page: Page) => {
    const filters = page.getByRole("search", { name: "Filtros" });
    await filters
      .getByRole("button", { name: /^(Filtros|Tipo|Cliente)/ })
      .first()
      .click();
    await page
      .locator("[role=option], [role=menuitemradio], [data-slot=sheet-content] select")
      .first()
      .waitFor();
  };
  /** En el móvil, el menú es un panel; con sitio, la barra se pliega y se despliega. */
  const toggleMenu = async (page: Page) => {
    await page.getByRole("button", { name: /menú/i }).first().click();
  };
  return [
    { name: "home", path: "/" },
    { name: "menu", path: "/", act: toggleMenu },
    { name: "home-other", path: `/?person=${other}` },
    { name: "issues", path: "/work-items" },
    { name: "issues-team", path: "/work-items?scope=team" },
    { name: "issues-filters", path: "/work-items?scope=team", act: openFilters },
    { name: "issues-empty", path: "/work-items?type=Epic" },
    { name: "item-expensive", path: `/work-items/${find((i) => i.delivered && i.expensive)}` },
    {
      name: "item-ongoing",
      path: `/work-items/${find((i) => !i.delivered && i.type === "Feature")}`,
    },
    { name: "item-untyped", path: `/work-items/${find((i) => i.type === null)}` },
    { name: "item-missing", path: "/work-items/00000000-0000-7000-8000-000000000000" },
    { name: "team", path: "/team" },
    { name: "team-month", path: "/team?period=month" },
    { name: "team-filters", path: "/team", act: openFilters },
    { name: "timesheet", path: `/timesheet?day=${home.pending.unconfirmed.at(-1) ?? day(0)}` },
    { name: "timesheet-confirmed", path: `/timesheet?day=${day(-7)}` },
    { name: "timesheet-rejected", path: `/timesheet?day=${exported("failed")}` },
    { name: "timesheet-retrying", path: `/timesheet?day=${exported("retrying")}` },
    { name: "timesheet-future", path: `/timesheet?day=${day(1)}` },
    {
      name: "timesheet-picker",
      path: `/timesheet?day=${day(0)}`,
      act: async (page) => {
        await page
          .getByRole("checkbox", { name: /^Marcar (?!todo)/ })
          .first()
          .click();
        await page.getByRole("button", { name: /^Asignar .* a una tarea o issue$/ }).click();
        await page.getByRole("option").first().waitFor();
      },
    },
    { name: "projects", path: "/projects" },
    { name: "project", path: `/projects/${project}` },
    { name: "projects-quarter", path: "/projects?period=quarter&mode=api" },
    { name: "projects-no-days", path: "/projects", answers: withoutDays(projects) },
    { name: "project-no-days", path: `/projects/${project}`, answers: withoutDays(projects) },
    { name: "close", path: "/period-close" },
    { name: "close-before-launch", path: "/period-close", answers: closedBeforeLaunch(closing) },
    {
      name: "close-warnings",
      path: "/period-close",
      answers: { [checklist]: { ...closing, warnings: closeWarnings(closing.people, month) } },
    },
    { name: "report", path: "/reports" },
    { name: "report-tasks", path: "/reports?level=prs" },
    { name: "catalog", path: "/catalog" },
    { name: "catalog-projects", path: "/catalog", act: tab("Proyectos") },
    { name: "catalog-subs", path: "/catalog", act: tab("Suscripciones") },
    {
      name: "catalog-picker",
      path: "/catalog",
      act: async (page) => {
        await page.getByRole("checkbox", { name: "Marcar todo" }).last().click();
        await page.getByRole("toolbar").waitFor();
      },
    },
    {
      name: "catalog-model-picker",
      path: "/catalog",
      act: async (page) => {
        await page.getByRole("checkbox", { name: "Marcar todo" }).first().click();
        await page.getByRole("button", { name: /^Asignar .* a un modelo$/ }).click();
        await page.getByRole("option", { name: /^Sin precio/ }).waitFor();
      },
    },
    {
      name: "catalog-new-client",
      path: "/catalog",
      act: async (page) => {
        await page.getByRole("checkbox", { name: "Marcar todo" }).last().click();
        await page.getByRole("button", { name: /^Asignar .* a un cliente$/ }).click();
        await page.getByRole("option", { name: "Nuevo cliente…" }).click();
        await page.getByRole("dialog", { name: "Nuevo cliente" }).waitFor();
      },
    },
    {
      name: "catalog-dialog",
      path: "/catalog",
      act: async (page) => {
        await tab("Proyectos")(page);
        await page
          .getByRole("button", { name: /^Acciones de/ })
          .first()
          .click();
        await page.getByRole("menuitem", { name: "Archivar…" }).click();
        await page.getByRole("alertdialog").waitFor();
      },
    },
    {
      name: "catalog-change-client",
      path: "/catalog",
      answers: { "/v1/periods": { items: [CLOSED_MONTH] } },
      act: async (page) => {
        await tab("Proyectos")(page);
        await page
          .getByRole("button", { name: /^Acciones de/ })
          .first()
          .click();
        await page.getByRole("menuitem", { name: "Cambiar de cliente…" }).click();
        await page.getByText("Las horas de esos meses no se mueven.").waitFor();
      },
    },
    { name: "health", path: "/health" },
    {
      name: "health-tool",
      path: "/health",
      act: async (page) => {
        await page.getByRole("button", { name: /^Claude Code 2\.2\.0/ }).click();
      },
    },
    {
      name: "health-device",
      path: "/health",
      act: async (page) => {
        await page.getByRole("button", { name: /forge doctor falla/ }).click();
      },
    },
    {
      name: "health-resync-dialog",
      path: "/health",
      act: async (page) => {
        await page.getByRole("button", { name: "Pedir relectura" }).click();
        await page.getByRole("dialog", { name: "Pedir una relectura" }).waitFor();
        // Desplazada, lo que pasa bajo la barra fija parecería un solape.
        await page.evaluate(() => window.scrollTo(0, 0));
      },
    },
    {
      name: "health-rejected",
      path: "/health",
      answers: { "/v1/admin/health": onlyRejected(health) },
      act: async (page) => {
        await page.getByRole("button", { name: /usos rechazados/ }).click();
      },
    },
    { name: "settings-account", path: "/settings?tab=account" },
    {
      name: "settings-key-dialog",
      path: "/settings?tab=account",
      answers: { "/v1/me/credentials/redmine": KEY },
      act: async (page) => {
        await page.getByRole("button", { name: "Quitar", exact: true }).click();
        await page.getByRole("alertdialog").waitFor();
      },
    },
    { name: "settings-devices", path: "/settings?tab=devices" },
    {
      name: "settings-devices-tools",
      path: "/settings?tab=devices",
      answers: { "/v1/me/devices": { items: TOOL_DEVICES } },
    },
    {
      name: "settings-devices-new",
      path: "/settings?tab=devices",
      answers: { "/v1/me/devices": { items: NEW_DEVICES } },
    },
    {
      name: "settings-add-device-dialog",
      path: "/settings?tab=devices",
      act: async (page) => {
        await page.getByRole("button", { name: "Añadir dispositivo" }).click();
        await page.getByRole("dialog", { name: "Añadir un dispositivo" }).waitFor();
      },
    },
    {
      name: "settings-devices-dialog",
      path: "/settings?tab=devices",
      act: async (page) => {
        await page
          .getByRole("button", { name: /^Acciones de/ })
          .first()
          .click();
        await page.getByRole("menuitem", { name: "Quitar dispositivo…" }).click();
        await page.getByRole("alertdialog").waitFor();
      },
    },
    { name: "settings-privacy", path: "/settings?tab=privacy" },
    { name: "onboarding", path: "/onboarding" },
    { name: "onboarding-intro", path: "/onboarding", act: step("Antes de empezar") },
    { name: "onboarding-install", path: "/onboarding", act: step("Instala Forge") },
    { name: "onboarding-redmine", path: "/onboarding", act: step("Conecta Redmine") },
    {
      name: "onboarding-redmine-key",
      path: "/onboarding",
      answers: {
        "/v1/me/credentials/redmine": null,
        "/v1/me": {
          ...me,
          onboarding: { ...me.onboarding, steps: { ...me.onboarding.steps, redmine: false } },
        },
      },
    },
    { name: "not-found", path: "/no-existe" },
    { name: "ana-home", path: "/", user: NON_MANAGER },
    { name: "ana-team", path: "/team", user: NON_MANAGER },
    { name: "ana-forbidden", path: "/catalog", user: NON_MANAGER },
  ];
};

/** Lo que se mide dentro de la página. Va serializado: no puede usar nada de fuera. */
const measure = (mobile: boolean): { rule: string; detail: string }[] => {
  const out: { rule: string; detail: string }[] = [];
  const add = (rule: string, detail: string) => out.push({ rule, detail });
  const root = document.documentElement;
  const vw = root.clientWidth;
  if (root.scrollWidth > vw + 1) add("page-overflow", `${root.scrollWidth - vw} px`);
  const short = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 60);
  const visible = (el: Element) => {
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const inside = (el: Element, selector: string) => el.closest(selector) !== null;
  /** ¿Lo recorta o lo desplaza algún antepasado? */
  const scroller = (el: Element): Element | null => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      if (/(auto|scroll)/.test(getComputedStyle(p).overflowX)) return p;
    }
    return null;
  };

  // Textos: cada nodo de texto visible con sus cajas de línea.
  const texts: { el: Element; text: string; rects: DOMRect[] }[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    const text = node.textContent ?? "";
    if (!el || !text.trim() || !visible(el) || inside(el, ".sr-only, option, script, style"))
      continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    // Lo que recorta un antepasado (line-clamp, truncate, overflow) no se ve: no cuenta.
    let rects = [...range.getClientRects()];
    for (let p: Element | null = el; p && p !== document.body; p = p.parentElement) {
      const o = getComputedStyle(p);
      if (o.overflowX === "visible" && o.overflowY === "visible") continue;
      const c = p.getBoundingClientRect();
      rects = rects
        .map((r) => {
          const left = Math.max(r.left, c.left);
          const top = Math.max(r.top, c.top);
          return new DOMRect(
            left,
            top,
            Math.min(r.right, c.right) - left,
            Math.min(r.bottom, c.bottom) - top,
          );
        })
        .filter((r) => r.width > 1 && r.height > 3);
    }
    if (rects.length > 0) texts.push({ el, text: short(text), rects });
  }

  const SIZES = new Set([12, 13, 15, 17, 20, 22]);
  const seen = new Set<string>();
  for (const t of texts) {
    const s = getComputedStyle(t.el);
    const size = Number.parseFloat(s.fontSize);
    const weight = Number(s.fontWeight);
    const key = `${size}/${weight}`;
    if ((!SIZES.has(size) || (weight !== 400 && weight !== 650)) && !seen.has(key)) {
      seen.add(key);
      add("type-scale", `${size}px/${weight}: «${t.text}»`);
    }
    for (const r of t.rects) {
      if ((r.right > vw + 1 || r.left < -1) && !scroller(t.el)) {
        add("text-offscreen", `«${t.text}» x=${Math.round(r.left)}…${Math.round(r.right)}`);
        break;
      }
    }
    // Texto que se sale de su bloque.
    let block: Element | null = t.el;
    while (block && getComputedStyle(block).display.startsWith("inline"))
      block = block.parentElement;
    if (block) {
      const b = block.getBoundingClientRect();
      const clip = getComputedStyle(block).overflowX !== "visible";
      const worst = Math.max(...t.rects.map((r) => r.right)) - b.right;
      if (
        !clip &&
        worst > 2 &&
        getComputedStyle(block).position !== "absolute" &&
        !inside(block, "[data-chart]")
      ) {
        add("text-escapes", `«${t.text}» +${Math.round(worst)} px`);
      }
      if (
        clip &&
        block.scrollWidth > block.clientWidth + 1 &&
        !(block as HTMLElement).title &&
        !block.closest("[title]")
      ) {
        add("text-cut", `«${t.text}»`);
      }
    }
  }
  // Una caja que se desplaza en horizontal sin querer (las pestañas que no caben, sí).
  for (const el of document.querySelectorAll("body *")) {
    if (
      /(auto|scroll)/.test(getComputedStyle(el).overflowX) &&
      el.scrollWidth > el.clientWidth + 1 &&
      !el.matches("[role=tablist], pre")
    )
      add("scroll-x", `${el.tagName.toLowerCase()} +${el.scrollWidth - el.clientWidth} px`);
  }
  // Solapes entre textos de elementos distintos.
  const boxes = texts.flatMap((t) => t.rects.map((r) => ({ t, r })));
  const reported = new Set<string>();
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i] as (typeof boxes)[number];
      const b = boxes[j] as (typeof boxes)[number];
      if (a.t === b.t) continue;
      const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
      const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      if (w > 2 && h > 5) {
        if (a.t.el.contains(b.t.el) || b.t.el.contains(a.t.el)) continue;
        const pa = a.t.el.closest(
          "[data-radix-popper-content-wrapper], [role=dialog], [role=alertdialog], [role=toolbar], nav",
        );
        const pb = b.t.el.closest(
          "[data-radix-popper-content-wrapper], [role=dialog], [role=alertdialog], [role=toolbar], nav",
        );
        if (pa !== pb) continue;
        const key = `${a.t.text}|${b.t.text}`;
        if (!reported.has(key)) add("text-overlap", `«${a.t.text}» y «${b.t.text}»`);
        reported.add(key);
      }
    }
  }
  // Contraste (AA) sobre el fondo opaco compuesto.
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
  const rgba = (color: string): number[] => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0, (d[3] ?? 0) / 255];
  };
  const over = (top: number[], under: number[]) =>
    [0, 1, 2].map((k) => (top[k] ?? 0) * (top[3] ?? 1) + (under[k] ?? 0) * (1 - (top[3] ?? 1)));
  const lum = (c: number[]) => {
    const [r, g, b] = c.map((v) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
  };
  const contrastSeen = new Set<string>();
  for (const t of texts) {
    if (inside(t.el, ":disabled, [aria-disabled=true]")) continue;
    const stack: number[][] = [];
    for (let p: Element | null = t.el; p; p = p.parentElement) {
      const c = rgba(getComputedStyle(p).backgroundColor);
      if ((c[3] ?? 0) > 0) stack.push(c);
      if ((c[3] ?? 0) === 1) break;
    }
    const bg = stack.reduceRight<number[]>((under, c) => over(c, under), [255, 255, 255]);
    const fg = over(rgba(getComputedStyle(t.el).color), bg);
    const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x) as [number, number];
    const ratio = (hi + 0.05) / (lo + 0.05);
    const key = `${fg.map(Math.round)}/${bg.map(Math.round)}`;
    if (ratio < 4.5 && !contrastSeen.has(key)) {
      contrastSeen.add(key);
      add("contrast", `${ratio.toFixed(2)}:1 «${t.text}»`);
    }
  }
  // Objetivos: 24 px como mínimo (WCAG 2.2) y 40 px de alto en móvil para botones y campos.
  for (const el of document.querySelectorAll(
    "main button, main select, main input, main a, nav a, nav button, [data-slot=bar] button",
  )) {
    if (!visible(el) || inside(el, ".sr-only, [data-chart]")) continue;
    const r = el.getBoundingClientRect();
    // Lo que crece con un `::before` invisible alrededor del icono.
    const halo = getComputedStyle(el, "::before");
    const extra =
      halo.position === "absolute" ? -2 * Math.min(0, Number.parseFloat(halo.top) || 0) : 0;
    const inline =
      getComputedStyle(el).display === "inline" ||
      getComputedStyle(el).textDecorationLine === "underline";
    const name = short(el.getAttribute("aria-label") ?? el.textContent ?? el.tagName);
    // Un enlace estirado con `::after` se pulsa en toda su fila.
    if (inline || getComputedStyle(el, "::after").position === "absolute") continue;
    // Igual con una casilla cuyo halo cubre la fila.
    if (halo.position === "absolute" && getComputedStyle(el).position === "static") continue;
    if (r.height + extra < 24 || r.width + extra < 24)
      add("target-min", `${Math.round(r.width)}×${Math.round(r.height)} «${name}»`);
    else if (mobile && r.height + extra < 40)
      add("target-touch", `${Math.round(r.width)}×${Math.round(r.height)} «${name}»`);
  }
  // La barra de lo marcado, entera dentro de la ventana.
  for (const el of document.querySelectorAll("[role=toolbar] *")) {
    const r = el.getBoundingClientRect();
    if (r.width > 1 && r.right > vw) add("toolbar-cut", short(el.textContent ?? el.tagName));
  }
  // Titular y párrafos legibles.
  const h1 = document.querySelectorAll("h1");
  if (h1.length !== 1) add("h1-count", String(h1.length));
  for (const h of h1) {
    const lines = Math.round(
      h.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(h).lineHeight),
    );
    if (lines > (mobile ? 5 : vw < 1024 ? 4 : 3))
      add("h1-lines", `${lines} líneas: «${short(h.textContent ?? "")}»`);
  }
  // Hojas de una misma columna: todas con la misma caja izquierda y derecha.
  const columns = new Map<Element | null, Set<string>>();
  for (const s of document.querySelectorAll("main [data-sheet]")) {
    // En una rejilla van unas al lado de otras.
    if (s.parentElement && getComputedStyle(s.parentElement).display === "grid") continue;
    const r = s.getBoundingClientRect();
    const edges = columns.get(s.parentElement) ?? new Set();
    columns.set(s.parentElement, edges.add(`${Math.round(r.left)}–${Math.round(r.right)}`));
  }
  for (const edges of columns.values()) {
    if (edges.size > 1) add("sheet-edges", [...edges].join(" | "));
  }
  return out;
};

const login = async (browser: Browser, user: { username: string; password: string }) => {
  const context = await browser.newContext({ locale: "es-ES", timezoneId: "Europe/Madrid" });
  const page = await context.newPage();
  await page.goto(WEB);
  await page.locator("#username").fill(user.username);
  await page.locator("#password").fill(user.password);
  await page.locator("#kc-login").click();
  await page.locator("h1").first().waitFor();
  const storage = await context.storageState();
  await context.close();
  return storage;
};

const settle = async (page: Page) => {
  await page.locator("h1").first().waitFor({ timeout: 20_000 });
  await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
  await page.waitForFunction(
    () => !/Cargando/.test(document.querySelector("main")?.textContent ?? ""),
    null,
    { timeout: 15_000 },
  );
  await page.evaluate(() => document.fonts.ready);
};

const main = async () => {
  // Entera, empieza de cero; por partes (que se pueden lanzar a la vez), cada una pisa lo suyo.
  if (process.argv.length <= 2) await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch();
  const list = (await states()).filter((s) => only === "" || new RegExp(only).test(s.name));
  const sessions = new Map([
    [USER.username, await login(browser, USER)],
    [NON_MANAGER.username, await login(browser, NON_MANAGER)],
  ]);
  const views = widths
    .split(",")
    .map(Number)
    .flatMap((width) =>
      schemes
        .split(",")
        .filter((s) => s === "light" || DARK_WIDTHS.has(width))
        .map((scheme) => ({ width, scheme })),
    );
  const jobs = views.flatMap((view) => list.map((state) => ({ view, state })));
  const findings: Finding[] = [];
  const run = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const { view, state } = job;
      const id = `${view.width}-${view.scheme}`;
      const mobile = view.width < 768;
      const context = await browser.newContext({
        locale: "es-ES",
        timezoneId: "Europe/Madrid",
        colorScheme: view.scheme as "light" | "dark",
        viewport: { width: view.width, height: mobile ? 844 : 900 },
        storageState: sessions.get((state.user ?? USER).username) ?? { cookies: [], origins: [] },
        reducedMotion: "reduce",
        // Con el dedo, los controles crecen (`pointer: coarse`).
        ...(view.width < 1024 ? { hasTouch: true, isMobile: true } : {}),
      });
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      const note = (rule: string, detail: string) =>
        findings.push({ state: state.name, view: id, rule, detail });
      page.on("pageerror", (e) => note("page-error", e.message.slice(0, 160)));
      page.on("console", (m) => {
        if (m.type() === "error" && !/status of (403|404|503)/.test(m.text()))
          note("console", m.text().slice(0, 160));
      });
      try {
        for (const [path, json] of Object.entries(state.answers ?? {})) {
          await page.route(
            (url) => url.pathname === path,
            (route) => route.fulfill({ json }),
          );
        }
        await page.goto(`${WEB}${state.path}`);
        await settle(page);
        if (state.act) {
          await state.act(page);
          await settle(page);
        }
        for (const f of await page.evaluate(measure, mobile)) note(f.rule, f.detail);
        await page.screenshot({
          path: join(OUT, `${state.name}.${id}.png`),
          fullPage: !/picker|filters|dialog|new|^menu/.test(state.name),
        });
      } catch (error) {
        note("failed", (error as Error).message.split("\n")[0]?.slice(0, 200) ?? "");
      }
      await context.close();
    }
  };
  await Promise.all(Array.from({ length: 6 }, run));
  await browser.close();
  const groups = new Map<string, { views: Set<string>; n: number }>();
  for (const f of findings) {
    const key = `${f.rule} · ${f.state} · ${f.detail}`;
    const g = groups.get(key) ?? { views: new Set(), n: 0 };
    g.views.add(f.view);
    g.n++;
    groups.set(key, g);
  }
  for (const [key, g] of [...groups].sort()) console.log(`${key}  [${[...g.views].join(" ")}]`);
  const byRule = new Map<string, number>();
  for (const f of findings) byRule.set(f.rule, (byRule.get(f.rule) ?? 0) + 1);
  const rules = [...byRule].map(([rule, n]) => `${rule} ${n}`);
  console.log(
    `\n${findings.length} hallazgos en ${views.length * list.length} vistas. ${rules.join(", ")}`,
  );
  process.exitCode = findings.length > 0 ? 1 : 0;
};
await main();
