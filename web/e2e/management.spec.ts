// Aceptación de P5.4e (docs/phases/phase-5.md): Cierre de mes, el Informe, Catálogo, Salud y Ajustes
// no dicen nada falso; y de P5.6b: cambiar un proyecto de cliente avisa del ajuste; y de P4.6a: un mes
// cerrado anterior al lanzamiento es de solo lectura. Contra `make dev`; ver e2e/README.md. No siembra
// nada: las respuestas salen del navegador.
import { expect, type Page, test } from "@playwright/test";
import type { components } from "../src/api/schema.gen.ts";
import { toolStatus, USER } from "./seed.ts";

type Schemas = components["schemas"];

const signIn = async (page: Page) => {
  await page.goto("/");
  await page.locator("#username").fill(USER.username);
  await page.locator("#password").fill(USER.password);
  await page.locator("#kc-login").click();
  await page.locator("h1").first().waitFor();
};
const answer = (page: Page, path: string, json: unknown) =>
  page.route(
    (url) => url.pathname === path,
    (route) => route.fulfill({ json }),
  );
const title = (page: Page) => page.getByRole("heading", { level: 1 });

const period = (
  month: string,
  over: Partial<Schemas["PeriodSummary"]> = {},
): Schemas["PeriodSummary"] => ({
  period: month,
  status: "open",
  snapshotVersion: 0,
  closedAt: null,
  closedBy: null,
  reopenedAt: null,
  reopenedBy: null,
  reopenReason: null,
  target: null,
  closeBlockedBy: null,
  beforeLaunch: false,
  ...over,
});
const checklist = (
  summary: Schemas["PeriodSummary"],
  undecidedModels: Schemas["PeriodChecklist"]["undecidedModels"] = [],
): Schemas["PeriodChecklist"] => ({
  ...summary,
  undecidedModels,
  unvalued: { total: 0, byReason: {} },
  people: [],
  warnings: [],
  subscriptions: [],
  adjustments: [],
});

const client = (n: number, name: string, archived: boolean): Schemas["Client"] => ({
  id: `0193e2e0-0000-7000-8000-00000000072${n}`,
  name,
  internal: false,
  archived,
  projects: archived ? 0 : 1,
});
const ACTIVE = client(1, "Talleres Ebro", false);
const USED = client(2, "Aceros Moncayo", true);
const HOURS_ONLY = client(3, "Bodegas Jalón", true);

const report = (
  c: Schemas["Client"],
  month: string,
  costEur: string,
  events: number,
): Schemas["ClientReport"] => {
  const totals = {
    costEur,
    apiCostEur: costEur,
    events,
    unpricedEvents: 0,
    hours: "10.00",
    eurPerHour: null,
  };
  return {
    client: { id: c.id, name: c.name },
    period: month,
    status: "closed",
    snapshotVersion: 1,
    closedAt: "2026-12-02T09:00:00Z",
    totals,
    projects: [
      { ...totals, projectId: "0193e2e0-0000-7000-8000-000000000731", name: "Portal", tasks: [] },
    ],
    adjustments: [],
  };
};

test("un cliente archivado con uso sale en los informes del mes, al final (D86)", async ({
  page,
}) => {
  await signIn(page);
  const november = period("2026-11", {
    status: "closed",
    snapshotVersion: 1,
    closedAt: "2026-12-02T09:00:00Z",
    closedBy: "Marta",
  });
  await answer(page, "/v1/periods", { items: [november] });
  await answer(page, "/v1/periods/2026-11/checklist", checklist(november));
  await answer(page, "/v1/clients", { items: [USED, HOURS_ONLY, ACTIVE] });
  for (const [c, cost, events] of [
    [ACTIVE, "20.000000", 4],
    [USED, "12.500000", 3],
    [HOURS_ONLY, "0.000000", 0],
  ] as const) {
    await answer(page, `/v1/reports/clients/${c.id}`, report(c, "2026-11", cost, events));
  }
  await page.goto("/period-close");
  const list = page.getByRole("list", { name: "Informes de noviembre" });
  await expect(list.getByRole("link")).toHaveText(["Talleres Ebro", "Aceros Moncayo (archivado)"]);

  await list.getByRole("link", { name: "Aceros Moncayo (archivado)" }).click();
  await expect(title(page)).toHaveText("Informe de noviembre");
  const select = page.getByRole("combobox", { name: "Cliente" });
  await expect(select).toHaveValue(USED.id);
  await expect(select.locator("option")).toHaveText([
    "Talleres Ebro",
    "Aceros Moncayo (archivado)",
  ]);
  // También sin venir de él: el filtro lo ofrece.
  await page.goto("/reports");
  await expect(select).toHaveValue(ACTIVE.id);
  await expect(select.locator("option")).toHaveCount(2);
});

test("un mes cerrado anterior al lanzamiento es de solo lectura (D214)", async ({ page }) => {
  await signIn(page);
  const current = period("2026-12", { closeBlockedBy: "not_finished" });
  const november = period("2026-11", {
    status: "closed",
    snapshotVersion: 1,
    closedAt: "2026-12-02T09:00:00Z",
    closedBy: "Marta",
  });
  const reopen = page.getByRole("button", { name: "Reabrir noviembre" });
  const days = page.getByRole("heading", { name: "Días por persona" });
  const open = async (month: Schemas["PeriodSummary"]) => {
    await answer(page, "/v1/periods", { items: [current, month] });
    await answer(page, "/v1/periods/2026-11/checklist", checklist(month));
    await page.goto("/period-close");
    await expect(title(page)).toHaveText("Noviembre está cerrado");
    await expect(
      page.getByRole("list", { name: "Informes de noviembre" }).getByRole("link"),
    ).toHaveText(["Talleres Ebro"]);
    await expect(page.getByRole("link", { name: "Informes", exact: true })).toBeVisible();
  };
  await answer(page, "/v1/clients", { items: [ACTIVE] });
  await answer(page, `/v1/reports/clients/${ACTIVE.id}`, report(ACTIVE, "2026-11", "20.000000", 4));
  await open(november);
  await expect(reopen).toBeVisible();
  await expect(days).toBeVisible();
  await open({ ...november, beforeLaunch: true });
  await expect(reopen).toHaveCount(0);
  await expect(days).toHaveCount(0);
  await expect(page.getByText("Nadie ha usado IA")).toHaveCount(0);
});

test("Catálogo nombra el mes que bloquean los modelos y qué pasa sin precio (D103)", async ({
  page,
}) => {
  await signIn(page);
  const alias: Schemas["ModelAlias"] = {
    id: "0193e2e0-0000-7000-8000-000000000741",
    raw: "copilot-nes-prueba",
    toolKind: null,
    status: "pending",
    model: null,
    suggestion: null,
    unvaluedUses: 12,
  };
  const november = period("2026-11", { closeBlockedBy: "blocked" });
  await answer(page, "/v1/periods", {
    items: [period("2026-12", { closeBlockedBy: "not_finished" }), november],
  });
  await answer(
    page,
    "/v1/periods/2026-11/checklist",
    checklist(november, [{ aliasId: alias.id, raw: alias.raw, toolKind: null, uses: 12 }]),
  );
  await answer(page, "/v1/model-aliases", { items: [alias] });
  await answer(page, "/v1/redmine/candidates", { items: [], lastSyncAt: null });
  await page.goto("/catalog");
  await expect(page.getByText("Impiden cerrar noviembre")).toBeVisible();
  await page.getByRole("checkbox", { name: `Marcar ${alias.raw}` }).click();
  await page.getByRole("button", { name: /^Asignar .* a un modelo$/ }).click();
  await expect(page.getByRole("option", { name: /^Sin precio/ })).toContainText(
    "Sin tarifa API; sin coste si la herramienta no lo reporta.",
  );
});

test("cambiar un proyecto de cliente avisa del ajuste si hay meses cerrados (D194)", async ({
  page,
}) => {
  await signIn(page);
  const project: Schemas["Project"] = {
    id: "0193e2e0-0000-7000-8000-000000000761",
    name: "Portal de pedidos",
    clientId: ACTIVE.id,
    archived: false,
    redmineProjectId: 412,
    redmineClosed: false,
    openChargeCodes: 3,
    members: 2,
  };
  await answer(page, "/v1/clients", { items: [ACTIVE] });
  await answer(page, "/v1/projects", { items: [project] });
  await answer(page, "/v1/model-aliases", { items: [] });
  await answer(page, "/v1/redmine/candidates", { items: [], lastSyncAt: null });
  const december = period("2026-12", { closeBlockedBy: "not_finished" });
  const dialog = page.getByRole("dialog", { name: "Cambiar de cliente" });
  const open = async (periods: Schemas["PeriodSummary"][]) => {
    await answer(page, "/v1/periods", { items: periods });
    await page.goto("/catalog");
    await page.getByRole("tab", { name: "Proyectos" }).click();
    await page.getByRole("button", { name: `Acciones de ${project.name}` }).click();
    await page.getByRole("menuitem", { name: "Cambiar de cliente…" }).click();
    await expect(dialog.getByRole("option", { name: ACTIVE.name })).toBeVisible();
  };
  await open([december, period("2026-11", { status: "closed", snapshotVersion: 1 })]);
  await expect(dialog).toContainText(
    "Si este proyecto tiene gasto en meses cerrados, pasará al cliente nuevo como ajuste en el próximo cierre. Las horas de esos meses no se mueven.",
  );
  // Sin ningún mes cerrado no hay ajuste que avisar.
  await open([december]);
  await expect(dialog).not.toContainText("meses cerrados");
  // Uno anterior al lanzamiento no tiene ajustes (D214); con otro posterior, sí hay que avisar.
  const old = period("2026-10", { status: "closed", snapshotVersion: 1, beforeLaunch: true });
  await open([december, old]);
  await expect(dialog).not.toContainText("meses cerrados");
  await open([december, period("2026-11", { status: "closed", snapshotVersion: 1 }), old]);
  await expect(dialog).toContainText("meses cerrados");
});

test("un dispositivo que nunca se ha conectado cuenta también en Ajustes (D172)", async ({
  page,
}) => {
  await signIn(page);
  const device: Schemas["Device"] = {
    id: "0193e2e0-0000-7000-8000-000000000751",
    label: "HIB-LT-04512",
    os: "linux",
    arch: "amd64",
    createdAt: "2026-12-11T08:00:00Z",
    connection: "offline",
    status: null,
  };
  await answer(page, "/v1/me/credentials/redmine", {
    login: "marta",
    last4: "9f3c",
    invalid: false,
    lastExportAt: null,
  });
  await answer(page, "/v1/me/devices", { items: [device] });
  await page.goto("/settings");
  await expect(title(page)).toHaveText(
    /^Tu HIB-LT-04512 no se conecta desde el (viernes\s11|11 de diciembre)$/,
  );
  await expect(page.getByRole("tab", { name: "Dispositivos" })).toHaveText("Dispositivos1");
  await expect(
    page.getByText(/^Sin conexión desde el (viernes\s11|11 de diciembre)$/),
  ).toBeVisible();
  // Recién añadido, se le espera.
  await answer(page, "/v1/me/devices", { items: [{ ...device, connection: "online" }] });
  await page.goto("/settings?tab=devices");
  await expect(title(page)).toHaveText("Todo al día");
  await expect(page.locator("header p")).toHaveText(
    "Tu HIB-LT-04512 aún no ha enviado su primera señal.",
  );
  await expect(page.getByText("Esperando su primera señal")).toBeVisible();
});

// Aceptación de P4.4b (D104, D172): lo que suma el menú se dice en la pantalla.
test("un dispositivo sin conexión que no cuenta sí cuenta si le falla una herramienta", async ({
  page,
}) => {
  await signIn(page);
  const at = new Date().toISOString();
  const windows: Schemas["Device"] = {
    id: "0193e2e0-0000-7000-8000-000000000752",
    label: "Portátil",
    os: "windows",
    arch: "amd64",
    createdAt: "2026-12-01T08:00:00Z",
    connection: "online",
    status: { at, cliVersion: "0.7.0", tools: [], discardedChannels: [] },
  };
  const silent = toolStatus("claude_code", "2.1.341", {
    state: "no_telemetry",
    reason: "config_missing",
    since: at,
  });
  const wsl: Schemas["Device"] = {
    ...windows,
    id: "0193e2e0-0000-7000-8000-000000000753",
    label: "WSL",
    os: "wsl",
    connection: "covered",
    status: {
      at,
      cliVersion: "0.7.0",
      tools: [{ ...silent, diaryDaysLeft: null }],
      discardedChannels: [],
    },
  };
  await answer(page, "/v1/me/devices", { items: [windows, wsl] });
  await page.goto("/settings?tab=devices");
  await expect(title(page)).toHaveText(
    /^No llega la telemetría de Claude Code en tu WSL desde el /,
  );
  await expect(page.getByRole("tab", { name: "Dispositivos" })).toHaveText("Dispositivos1");
  await expect(page.getByText(/^Tu Portátil sí se conecta\. Si está encendido/)).toBeVisible();
  // El otro, de un Forge anterior, no ha dicho qué herramientas tiene.
  await expect(page.getByText("Sin herramientas que enseñar todavía.")).toBeVisible();
});
