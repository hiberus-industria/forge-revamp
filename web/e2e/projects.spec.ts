// Aceptación de P3.2a (docs/phases/phase-3.md): Proyectos enseña a todos la IA por hora de cada
// proyecto; «Por persona» y el enlace al informe, solo a los managers (D10, D198); y de P4.6a,
// sin gasto por día si la API dice que no lo hay (D214). Contra `make dev`; ver e2e/README.md. Marta
// (manager) usa IA en la rama de una issue con tarea; Ana mira sin el rol.
import { expect, type Page, test } from "@playwright/test";
import type { components } from "../src/api/schema.gen.ts";
import {
  api,
  CATALOG,
  event,
  heartbeat,
  madridDay,
  NON_MANAGER,
  prepare,
  registerDevice,
  USER,
  withDb,
} from "./seed.ts";

const PROJECT = "Forge e2e";

test.beforeAll(async () => {
  const accessToken = await prepare(USER);
  await prepare(NON_MANAGER);
  const me = (await api("/v1/me", { token: accessToken })) as { id: string };
  const device = await registerDevice(accessToken);
  const now = new Date();
  const today = madridDay(now);
  await heartbeat(accessToken, device);
  const branch = `${CATALOG.issueWithTask.number}-pantalla-login`;
  await api("/v1/ingest/events", {
    token: accessToken,
    method: "POST",
    body: JSON.stringify({
      events: [
        event(device, new Date(now.getTime() - 120_000), branch),
        event(device, new Date(now.getTime() - 60_000), "main"),
      ],
    }),
  });
  await withDb((db) =>
    db.query(
      `INSERT INTO catalog.project_time_entries (external_id, project_id, charge_code_id,
         external_user, day, hours, synced_at)
       VALUES ('e2e-projects', $1, $2, 'e2e-marta', $3, 2, now())
       ON CONFLICT (external_id) DO UPDATE SET day = EXCLUDED.day, deleted_at = NULL`,
      [CATALOG.project, CATALOG.login.id, today],
    ),
  );
  // El worker imputa y valora tras la ingesta; la vista se rehace aquí (corre cada 5 min).
  await expect
    .poll(
      () =>
        withDb(async (db) => {
          const { rows } = await db.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM reporting.v_event_costs
             WHERE person_id = $1 AND attribution_status IS NOT NULL`,
            [me.id],
          );
          return rows[0]?.n ?? 0;
        }),
      { timeout: 120_000, intervals: [2_000] },
    )
    .toBe(2);
  await withDb((db) =>
    db.query("REFRESH MATERIALIZED VIEW CONCURRENTLY reporting.mv_daily_person_project"),
  );
});

const open = async (page: Page, user: { username: string; password: string }) => {
  await page.goto("/projects");
  await page.locator("#username").fill(user.username);
  await page.locator("#password").fill(user.password);
  await page.locator("#kc-login").click();
  await expect(page.getByRole("navigation", { name: "Principal" })).toBeVisible();
  await page.goto("/projects");
  await expect(page.getByRole("link", { name: PROJECT })).toBeVisible();
};

test("un manager ve el detalle por persona y el enlace al informe", async ({ page }) => {
  await open(page, USER);
  const row = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: PROJECT }) });
  await expect(row).toContainText("2 h");
  await expect(page.getByText("Sin imputar")).toBeVisible();

  // Los filtros van en la URL y pasan a la ficha.
  await page.getByRole("radio", { name: "Tarifa API" }).click();
  await expect(page).toHaveURL(/mode=api/);
  await page.getByRole("link", { name: PROJECT }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${CATALOG.project}\\?mode=api$`));
  await expect(page.getByRole("heading", { level: 1, name: PROJECT })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Por persona" })).toBeVisible();
  await expect(page.getByRole("link", { name: /^(Informe|Borrador) de / })).toBeVisible();

  await page.getByRole("link", { name: /Pantalla de login/ }).click();
  await expect(page).toHaveURL(new RegExp(`/work-items/${CATALOG.issueWithTask.id}$`));
});

test("sin rol de manager, el agregado sin personas ni informe", async ({ page }) => {
  await open(page, NON_MANAGER);
  await page.getByRole("link", { name: PROJECT }).click();
  await expect(page.getByRole("heading", { name: "Por tarea de Redmine" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Por persona" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /^(Informe|Borrador) de / })).toHaveCount(0);
  await expect(page.getByText("Marta")).toHaveCount(0);
});

test("sin gasto por día si el periodo incluye un mes cerrado anterior al lanzamiento (D214)", async ({
  page,
}) => {
  await open(page, NON_MANAGER);
  const strips = page.locator("[data-chart]");
  await expect(strips).toHaveCount(1);
  // Lo que contesta la API, como si el mes en curso fuera uno de ellos: los totales no cambian.
  await page.route(
    (url) => url.pathname === "/v1/dashboards/projects",
    async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as components["schemas"]["ProjectsDashboard"];
      const clients = body.clients.map((c) => ({
        ...c,
        projects: c.projects.map((p) => ({ ...p, days: [] })),
      }));
      await route.fulfill({ response, json: { ...body, withDays: false, clients } });
    },
  );
  await page.goto("/projects");
  const row = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: PROJECT }) });
  await expect(row).toContainText("2 h");
  await expect(strips).toHaveCount(0);
  await expect(page.getByText(/con gasto; el mayor|Sin gasto en el periodo/)).toHaveCount(0);

  await page.getByRole("link", { name: PROJECT }).click();
  await expect(page.getByRole("heading", { name: "Por tarea de Redmine" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "IA por hora" })).toBeVisible();
  await expect(page.getByRole("heading", { name: /^(Día a día|Semana a semana)$/ })).toHaveCount(0);
  await expect(strips).toHaveCount(0);
});
