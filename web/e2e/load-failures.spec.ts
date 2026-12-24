// Aceptación de P5.4a y P5.4b (docs/phases/phase-5.md): lo que ya se ve se conserva aunque falle una
// lectura, y lo que no se pudo leer se dice, sin darlo por vacío (D220). Contra `make dev`; ver
// e2e/README.md. No siembra nada: los datos y los fallos se contestan desde el navegador, y ninguna
// petición de horas llega a la API.
import { expect, type Locator, type Page, type Route, test } from "@playwright/test";
import type { components } from "../src/api/schema.gen.ts";
import { USER } from "./seed.ts";

type Schemas = components["schemas"];
type TimesheetDay = Schemas["TimesheetDay"];

const DAY = "2026-12-16";
const day: TimesheetDay = {
  day: DAY,
  status: "open",
  confirmedAt: null,
  periodClosed: false,
  version: "1",
  uses: 3,
  lines: [
    {
      id: "0193e2e0-0000-7000-8000-000000000901",
      chargeCode: null,
      minutesSuggested: 60,
      minutesFinal: null,
      minutes: 60,
      uses: 3,
      costEur: "1.500000",
      origins: [],
      export: null,
    },
  ],
  unassigned: { uses: 0, groups: [] },
  export: "none",
  newSinceConfirm: { uses: 0, unresolved: 0 },
  workday: {
    kind: "regular",
    hours: 8.5,
    trackerHours: 0,
    linesMinutes: 60,
    remainingMinutes: 450,
  },
};

const ME = "**/v1/me";
const problem = (status: number, type: string) => (route: Route) =>
  route.fulfill({
    status,
    contentType: "application/problem+json",
    body: JSON.stringify({ type, title: "Fallo de prueba", status }),
  });
const down = problem(500, "about:blank");

const signIn = async (page: Page) => {
  await page.goto("/");
  await page.locator("#username").fill(USER.username);
  await page.locator("#password").fill(USER.password);
  await page.locator("#kc-login").click();
  await page.locator("h1").first().waitFor();
};

test("con Horas abierta, que fallen las lecturas no quita la pantalla ni lo que se escribe", async ({
  page,
}) => {
  await page.clock.install();
  await signIn(page);
  const dayUrl = `**/v1/me/timesheets/${DAY}`;
  await page.route(dayUrl, (route) => route.fulfill({ json: day }));
  // Las horas a medio escribir no llegan a guardarse: siguen siendo un borrador.
  await page.route(`${dayUrl}/lines/*`, down);
  await page.goto(`/timesheet?day=${DAY}`);
  await page.getByRole("button", { name: "Añadir 15 minutos" }).click();
  const hours = page.getByText(/^1\sh\s15$/);
  await expect(hours).toBeVisible();
  // La acción que falla sí lo dice.
  await expect(page.getByText("Fallo de prueba", { exact: true })).toBeVisible();

  const failures = { me: 0, day: 0 };
  await page.route(ME, (route) => {
    failures.me += 1;
    return down(route);
  });
  await page.route(dayUrl, (route) => {
    failures.day += 1;
    return down(route);
  });
  // Pasa un minuto y se vuelve a la pestaña: se releen las dos.
  await page.clock.fastForward(61_000);
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  // Tres intentos cada una: solo entonces la lectura se da por fallida.
  await expect.poll(() => Math.min(failures.me, failures.day)).toBeGreaterThanOrEqual(3);
  await page.waitForTimeout(500);

  await expect(hours).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Principal" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reintentar" })).toHaveCount(0);
  await expect(page.getByText("El servidor no responde")).toHaveCount(0);
});

test("sin datos, se dice y «Reintentar» recupera la pantalla", async ({ page }) => {
  await signIn(page);
  await page.route(ME, down);
  await page.goto("/timesheet");
  await expect(page.getByRole("heading", { name: "El servidor no responde" })).toBeVisible();
  await page.unroute(ME);
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(page.getByRole("navigation", { name: "Principal" })).toBeVisible();
});

test("una cuenta que pierde el acceso deja de ver la pantalla, y al recargar también", async ({
  page,
}) => {
  await page.clock.install();
  await signIn(page);
  await page.goto("/settings?tab=privacy");
  const nav = page.getByRole("navigation", { name: "Principal" });
  await expect(nav).toBeVisible();
  await page.route(ME, problem(403, "urn:forge:no-access"));
  const noAccess = page.getByRole("heading", { name: "Tu cuenta no tiene acceso a Forge" });
  await page.clock.fastForward(61_000);
  await expect(noAccess).toBeVisible();
  await expect(nav).toHaveCount(0);
  await page.reload();
  await expect(noAccess).toBeVisible();
  await expect(page.getByRole("button", { name: "Entrar con otra cuenta" })).toBeVisible();
});

// ---- «No se pudo leer» no es «no hay» (P5.4b)

/** Una lectura que da 500 hasta `recover`; después contesta `json` o, sin él, la API. */
const failing = async (page: Page, path: string, json?: unknown) => {
  let broken = true;
  await page.route(
    (url) => url.pathname === path,
    (route) =>
      broken ? down(route) : json === undefined ? route.continue() : route.fulfill({ json }),
  );
  return {
    recover: () => {
      broken = false;
    },
  };
};
const answer = (page: Page, path: string, json: unknown) =>
  page.route(
    (url) => url.pathname === path,
    (route) => route.fulfill({ json }),
  );
const title = (page: Page) => page.getByRole("heading", { level: 1 });
const retry = (within: Page | Locator) => within.getByRole("button", { name: "Reintentar" });

const client = (n: number, name: string): Schemas["Client"] => ({
  id: `0193e2e0-0000-7000-8000-00000000070${n}`,
  name,
  internal: false,
  archived: false,
  projects: 1,
});
const ACME = client(1, "Acme");
const BETA = client(2, "Beta");
const candidate: Schemas["RedmineCandidate"] = {
  redmineProjectId: 412,
  name: "Picking por voz",
  identifier: "picking-voz",
  lastSeenAt: "2026-12-16T06:00:00Z",
  projectId: null,
  lastHoursOn: "2026-12-09",
  recentHours: true,
  dismissed: false,
};
const candidates = (items: Schemas["RedmineCandidate"][]) => ({
  items,
  lastSyncAt: new Date().toISOString(),
});

test("la ficha de un proyecto que no se pudo leer no dice que no tenga uso", async ({ page }) => {
  await signIn(page);
  const read = await failing(page, "/v1/dashboards/projects");
  await page.goto("/projects/0193e2e0-0000-7000-8000-000000000799");
  await expect(page.getByText("No se pudieron cargar los datos del proyecto.")).toBeVisible();
  await expect(title(page)).toHaveText("Proyecto");
  await expect(page.getByText(/no tiene uso/)).toHaveCount(0);
  read.recover();
  await retry(page).click();
  await expect(title(page)).toHaveText("Este proyecto no tiene uso de IA en el periodo");
});

test("Catálogo dice qué lista no se pudo leer, sin contar lo que queda por decidir", async ({
  page,
}) => {
  await signIn(page);
  const models = await failing(page, "/v1/model-aliases", { items: [] });
  await answer(page, "/v1/redmine/candidates", candidates([candidate]));
  await page.goto("/catalog");
  await expect(page.getByText("No se pudieron cargar los modelos.")).toBeVisible();
  await expect(title(page)).toHaveText("Catálogo");
  // Lo que sí se leyó está; el contador de la pestaña, que saldría corto, no.
  await expect(page.getByText(candidate.name)).toBeVisible();
  await expect(page.getByRole("tab", { name: "Por decidir" })).toHaveText("Por decidir");
  models.recover();
  await retry(page).click();
  await expect(title(page)).toHaveText("Una cosa por decidir");
  await expect(page.getByRole("tab", { name: "Por decidir" })).toHaveText("Por decidir1");
});

test("Catálogo sin leer Redmine no dice que nada espere ni que no se haya sincronizado", async ({
  page,
}) => {
  await signIn(page);
  await answer(page, "/v1/model-aliases", { items: [] });
  const redmine = await failing(page, "/v1/redmine/candidates", candidates([]));
  await page.goto("/catalog");
  await expect(page.getByText("No se pudieron cargar los proyectos de Redmine.")).toBeVisible();
  await expect(title(page)).toHaveText("Catálogo");
  await expect(page.getByText(/Nada espera|Sin sincronizar/)).toHaveCount(0);
  redmine.recover();
  await retry(page).click();
  await expect(title(page)).toHaveText("Nada por decidir");
});

test("al asignar un cliente, que no se puedan leer no es que no haya ninguno", async ({ page }) => {
  await signIn(page);
  await answer(page, "/v1/model-aliases", { items: [] });
  await answer(page, "/v1/redmine/candidates", candidates([candidate]));
  const clients = await failing(page, "/v1/clients", { items: [ACME] });
  await page.goto("/catalog");
  await page.getByRole("checkbox", { name: `Marcar ${candidate.name}` }).click();
  await page.getByRole("button", { name: /^Asignar .* a un cliente$/ }).click();
  await expect(page.getByText("No se pudieron cargar los clientes.")).toBeVisible();
  await expect(page.getByText("Ningún cliente con ese nombre.")).toHaveCount(0);
  clients.recover();
  await page.getByRole("option", { name: "Reintentar" }).click();
  await expect(page.getByRole("option", { name: ACME.name })).toBeVisible();
});

test("Ajustes no habla de Redmine si no pudo leer la clave", async ({ page }) => {
  await signIn(page);
  const device: Schemas["Device"] = {
    id: "0193e2e0-0000-7000-8000-000000000711",
    label: "HIB-LT-04512",
    os: "linux",
    arch: "amd64",
    createdAt: "2026-12-01T08:00:00Z",
    connection: "online",
    status: {
      at: new Date().toISOString(),
      cliVersion: "0.6.0",
      tools: [],
      discardedChannels: [],
    },
  };
  await answer(page, "/v1/me/devices", { items: [device] });
  const key = await failing(page, "/v1/me/credentials/redmine", {
    login: "marta",
    last4: "9f3c",
    invalid: false,
    lastExportAt: null,
  });
  await page.goto("/settings");
  await expect(page.getByText("No se pudieron cargar los datos de tu clave.")).toBeVisible();
  await expect(title(page)).toHaveText("Todo al día");
  const lead = page.locator("header p");
  await expect(lead).toHaveText("Tus dispositivos se conectan.");
  key.recover();
  await retry(page).click();
  await expect(lead).toHaveText("Tus dispositivos se conectan y Redmine recibe tus horas.");
});

test("Ajustes no dice que no haya dispositivos si no pudo leerlos", async ({ page }) => {
  await signIn(page);
  await answer(page, "/v1/me/credentials/redmine", {
    login: "marta",
    last4: "9f3c",
    invalid: false,
    lastExportAt: null,
  });
  const devices = await failing(page, "/v1/me/devices", { items: [] });
  await page.goto("/settings");
  await expect(page.getByText("No se pudieron cargar tus dispositivos.")).toBeVisible();
  await expect(title(page)).toHaveText("Ajustes");
  devices.recover();
  await retry(page).click();
  await expect(title(page)).toHaveText("Aún no tienes dispositivos");
});

test("Cierre de mes no da por clientes sin uso los informes que no pudo leer", async ({ page }) => {
  await signIn(page);
  const period: Schemas["PeriodSummary"] = {
    period: "2026-11",
    status: "closed",
    snapshotVersion: 1,
    closedAt: "2026-12-02T09:00:00Z",
    closedBy: "Marta",
    reopenedAt: null,
    reopenedBy: null,
    reopenReason: null,
    target: null,
    closeBlockedBy: null,
    beforeLaunch: false,
  };
  const checklist: Schemas["PeriodChecklist"] = {
    ...period,
    undecidedModels: [],
    unvalued: { total: 0, byReason: {} },
    people: [],
    warnings: [],
    subscriptions: [],
    adjustments: [],
  };
  /** Lo que mira la hoja: si tuvo uso o ajustes y su coste. */
  const report = (costEur: string, projects: unknown[]) => ({
    projects,
    adjustments: [],
    totals: { costEur, events: projects.length },
  });
  await answer(page, "/v1/periods", { items: [period] });
  await answer(page, "/v1/periods/2026-11/checklist", checklist);
  await answer(page, "/v1/clients", { items: [ACME, BETA] });
  const acme = await failing(page, `/v1/reports/clients/${ACME.id}`, report("12.500000", [{}]));
  const beta = await failing(page, `/v1/reports/clients/${BETA.id}`, report("0.000000", []));
  await page.goto("/period-close");
  await expect(page.getByText("No se pudieron cargar los informes de noviembre.")).toBeVisible();
  const nobody = page.getByText(/Ningún cliente tuvo uso/);
  await expect(nobody).toHaveCount(0);
  // Con uno leído, se enseña, y se sigue diciendo que faltan.
  acme.recover();
  await retry(page).click();
  await expect(page.getByRole("link", { name: ACME.name })).toBeVisible();
  await expect(page.getByText("No se pudieron cargar los demás informes.")).toBeVisible();
  beta.recover();
  await retry(page).click();
  await expect(retry(page)).toHaveCount(0);
  await expect(page.getByRole("link", { name: ACME.name })).toBeVisible();
  await expect(page.getByRole("link", { name: BETA.name })).toHaveCount(0);
});

test("Horas no se queda en blanco si no puede leer los días", async ({ page }) => {
  await signIn(page);
  const days = await failing(page, "/v1/me/timesheets", { days: [] });
  await page.goto("/timesheet");
  await expect(page.getByText("No se pudieron cargar los días de la semana.")).toBeVisible();
  await expect(title(page)).toHaveText("Horas");
  days.recover();
  await retry(page).click();
  await expect(page.getByRole("button", { name: "Día anterior" })).toBeVisible();
});

test("«Buscar» dice qué no pudo leer en vez de que no hay nada", async ({ page }) => {
  await signIn(page);
  await page.goto("/settings?tab=privacy");
  await title(page).waitFor();
  const issues = await failing(page, "/v1/dashboards/work-items");
  const projects = await failing(page, "/v1/dashboards/projects");
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Buscar" });
  await dialog.getByRole("combobox").fill("zzzz");
  await expect(dialog.getByText("No se pudieron cargar las issues y los proyectos.")).toBeVisible();
  const nothing = dialog.getByText("Nada con ese nombre.");
  await expect(nothing).toHaveCount(0);
  issues.recover();
  projects.recover();
  await dialog.getByRole("option", { name: "Reintentar" }).click();
  await expect(nothing).toBeVisible();
  await expect(dialog.getByRole("option", { name: "Reintentar" })).toHaveCount(0);
});
