// Aceptación de P3.2a (docs/phases/phase-3.md): Proyectos enseña a todos la IA por hora de cada
// proyecto; «Por persona» y el enlace al informe, solo a los managers (D10, D198). Contra `make dev`;
// ver e2e/README.md. Marta (manager) usa IA en la rama de una issue con tarea; Ana mira sin el rol.
import { expect, type Page, test } from "@playwright/test";
import {
  api,
  CATALOG,
  event,
  heartbeat,
  madridDay,
  monthStart,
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
  await heartbeat(accessToken, device, { since: monthStart(today), doneAt: now.toISOString() });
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
  await page.getByRole("button", { name: PROJECT }).click();
};

test("un manager ve el detalle por persona y el enlace al informe", async ({ page }) => {
  await open(page, USER);
  const row = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name: PROJECT }) });
  await expect(row).toContainText("2 h");
  await expect(page.getByText("Sin imputar")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Por persona" })).toBeVisible();
  await expect(page.getByRole("link", { name: /^(Informe|Borrador) de / })).toBeVisible();

  // Los filtros van en la URL.
  await page.getByRole("radio", { name: "Tarifa API" }).click();
  await expect(page).toHaveURL(/mode=api/);
  await expect(page.getByRole("radio", { name: "Tarifa API" })).toBeChecked();

  await page.getByRole("link", { name: /Pantalla de login/ }).click();
  await expect(page).toHaveURL(new RegExp(`/work-items/${CATALOG.issueWithTask.id}$`));
});

test("en el móvil, el detalle se abre en un panel y se cierra", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/projects");
  await page.locator("#username").fill(USER.username);
  await page.locator("#password").fill(USER.password);
  await page.locator("#kc-login").click();
  await page.locator("h1").first().waitFor();
  await page.goto("/projects");
  const panel = page.getByRole("dialog", { name: PROJECT });
  await expect(page.getByRole("button", { name: PROJECT })).toBeVisible();
  await expect(panel).toHaveCount(0);
  await page.getByRole("button", { name: PROJECT }).click();
  await expect(panel.getByRole("heading", { name: "Por tarea de Redmine" })).toBeVisible();
  await panel.getByRole("button", { name: "Cerrar" }).click();
  await expect(panel).toHaveCount(0);
});

test("sin rol de manager, el agregado sin personas ni informe", async ({ page }) => {
  await open(page, NON_MANAGER);
  await expect(page.getByRole("heading", { name: "Por tarea de Redmine" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Por persona" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /^(Informe|Borrador) de / })).toHaveCount(0);
  await expect(page.getByText("Marta")).toHaveCount(0);
});
