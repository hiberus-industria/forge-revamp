// Aceptación de P3.4b (docs/phases/phase-3.md): una persona no ve el Tu trabajo de otra y un manager
// sí; ni Issues ni la ficha enseñan nombres a quien no es manager («Otra persona», D92). Contra
// `make dev`; ver e2e/README.md. Marta (manager) y Ana (sin el rol) trabajan en la misma issue.
import { expect, type Page, test } from "@playwright/test";
import {
  api,
  CATALOG,
  event,
  heartbeat,
  NON_MANAGER,
  prepare,
  registerDevice,
  USER,
  withDb,
} from "./seed.ts";

const ISSUE = "Pantalla de login";
const BRANCH = `${CATALOG.issueWithTask.number}-pantalla-login`;

let marta: { id: string };
let ana: { id: string };

/** Una persona lista: dispositivo instalado y dos usos de hoy en la rama de la issue. */
const work = async (user: { username: string; password: string }): Promise<{ id: string }> => {
  const accessToken = await prepare(user);
  const me = (await api("/v1/me", { token: accessToken })) as { id: string };
  const device = await registerDevice(accessToken, `Equipo de ${user.username}`);
  const now = new Date();
  await heartbeat(accessToken, device);
  const events = [
    event(device, new Date(now.getTime() - 120_000), BRANCH),
    event(device, new Date(now.getTime() - 60_000), BRANCH),
  ];
  await api("/v1/ingest/events", {
    token: accessToken,
    method: "POST",
    body: JSON.stringify({ events }),
  });
  return me;
};

test.beforeAll(async () => {
  marta = await work(USER);
  ana = await work(NON_MANAGER);
  // El worker imputa y valora tras la ingesta: se espera a que los cuatro usos tengan su issue y su
  // coste, y se rehacen las vistas de la unidad de trabajo (`reporting.refresh` corre cada 5 min).
  await expect
    .poll(
      () =>
        withDb(async (db) => {
          const { rows } = await db.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM usage.usage_events e
             JOIN attribution.attributions a ON a.usage_event_id = e.id
             JOIN valuation.valuations v ON v.usage_event_id = e.id
             WHERE e.person_id = ANY($1::uuid[]) AND a.work_item_id = $2`,
            [[marta.id, ana.id], CATALOG.issueWithTask.id],
          );
          return rows[0]?.n ?? 0;
        }),
      { timeout: 120_000, intervals: [2_000] },
    )
    .toBe(4);
  await withDb(async (db) => {
    for (const view of ["mv_call_stats", "mv_session_stats", "mv_work_units"]) {
      await db.query(`REFRESH MATERIALIZED VIEW reporting.${view}`);
    }
  });
});

const signIn = async (page: Page, user: { username: string; password: string }) => {
  await page.goto("/");
  await page.locator("#username").fill(user.username);
  await page.locator("#password").fill(user.password);
  await page.locator("#kc-login").click();
  await expect(page.getByRole("navigation", { name: "Principal" })).toBeVisible();
};

test("una persona no ve el Tu trabajo de otra", async ({ page }) => {
  await signIn(page, NON_MANAGER);
  await page.goto(`/?person=${marta.id}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "El trabajo de otra persona es para managers" }),
  ).toBeVisible();
  await expect(page.getByText(ISSUE)).toHaveCount(0);
  await expect(page.getByText("Marta")).toHaveCount(0);
});

test("un manager ve el Tu trabajo de otra persona", async ({ page }) => {
  await signIn(page, USER);
  await page.goto(`/?person=${ana.id}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Ana lleva");
  const list = page.getByRole("list", { name: "Issues de la semana" });
  await expect(list.getByRole("link", { name: ISSUE })).toBeVisible();
  // Lo pendiente de «Horas» es de quien mira: no se ofrece en la semana de otra persona.
  await expect(page.getByRole("link", { name: /^Confirmar el/ })).toHaveCount(0);
});

test("Issues y la ficha dicen «Otra persona» a quien no es manager", async ({ page }) => {
  await signIn(page, NON_MANAGER);
  await page.goto("/work-items?scope=team");
  const row = page.getByRole("listitem").filter({ hasText: ISSUE });
  // «Tú y otra persona» (o «otras N personas» si la BD local guarda usos de pruebas anteriores).
  await expect(row).toContainText(/Tú y otras? /);
  await expect(page.getByText("Marta")).toHaveCount(0);

  await row.getByRole("link", { name: ISSUE }).click();
  await expect(page).toHaveURL(new RegExp(`/work-items/${CATALOG.issueWithTask.id}$`));
  await expect(page.getByRole("heading", { level: 1, name: ISSUE })).toBeVisible();
  const sessions = page.getByRole("table").filter({ hasText: "Herramienta" });
  await expect(sessions).toBeVisible();
  await expect(sessions.getByRole("columnheader", { name: "Persona" })).toHaveCount(0);
  await expect(page.getByText("Marta")).toHaveCount(0);
});

test("la ficha de una issue sin usos dice que solo queda su gasto, en Proyectos (D214)", async ({
  page,
}) => {
  await signIn(page, NON_MANAGER);
  // Se llega desde Proyectos o desde un comentario de PR, también si el corte borró sus usos: 404.
  await page.goto("/work-items/00000000-0000-7000-8000-000000000000");
  await expect(
    page.getByRole("heading", { level: 1, name: "Forge no tiene usos de esta issue" }),
  ).toBeVisible();
  await expect(
    page.getByText("De las anteriores al lanzamiento solo queda su gasto, en Proyectos."),
  ).toBeVisible();
  await page.getByRole("link", { name: "Ver las issues" }).click();
  await expect(page).toHaveURL(/\/work-items$/);
});

test("un manager ve los nombres en Issues y en la ficha", async ({ page }) => {
  await signIn(page, USER);
  await page.goto("/work-items?scope=team");
  const row = page.getByRole("listitem").filter({ hasText: ISSUE });
  await expect(row).toContainText("Ana");
  await row.getByRole("link", { name: ISSUE }).click();
  const sessions = page.getByRole("table").filter({ hasText: "Herramienta" });
  await expect(sessions.getByRole("columnheader", { name: "Persona" })).toBeVisible();
  await expect(sessions).toContainText("Ana Usuaria");
});
