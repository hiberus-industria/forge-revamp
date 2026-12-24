// Aceptación de P5.4a (docs/phases/phase-5.md): lo que ya se ve se conserva aunque falle una lectura
// (D220). Contra `make dev`; ver e2e/README.md. No siembra nada: el día y los fallos se contestan
// desde el navegador, y ninguna petición de horas llega a la API.
import { expect, type Page, type Route, test } from "@playwright/test";
import type { components } from "../src/api/schema.gen.ts";
import { USER } from "./seed.ts";

type TimesheetDay = components["schemas"]["TimesheetDay"];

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
