// Aceptación de P2.4c (docs/phases/phase-2.md): Primeros pasos con la usuaria de prueba del realm de
// desarrollo, contra `make dev`. El CLI se simula con la API: alta del dispositivo, heartbeat e
// ingesta. Ver e2e/README.md.
import { expect, type Locator, type Page, type Route, test } from "@playwright/test";
import {
  api,
  event,
  heartbeat,
  madridDay,
  monthStart,
  prepare,
  registerDevice,
  USER,
} from "./seed.ts";

/** Entra con la persona de prueba; sin dispositivos, `/` lleva a Primeros pasos. */
const signIn = async (page: Page) => {
  await page.goto("/");
  await page.locator("#username").fill(USER.username);
  await page.locator("#password").fill(USER.password);
  await page.locator("#kc-login").click();
};

/** Cómo se instala: un sistema cada vez, dónde se pega y su comando. */
const expectInstallGuide = async (place: Locator) => {
  await expect(place.getByText("Pega esto en una terminal")).toBeVisible();
  await expect(
    place.getByText(/^curl -fsSL http:\/\/localhost:\d+\/install\.sh \| bash$/),
  ).toBeVisible();
  await place.getByRole("radio", { name: "Windows" }).click();
  await expect(place.getByText("Pega esto en PowerShell")).toBeVisible();
  await expect(place.getByText(/^irm http:\/\/localhost:\d+\/install\.ps1 \| iex$/)).toBeVisible();
  await expect(place.getByText(/^curl /)).toHaveCount(0);
};

const steps = (page: Page) => page.getByRole("navigation", { name: "Primeros pasos" });

test("una persona sin dispositivos instala Forge y la página avanza sola con el heartbeat", async ({
  page,
}) => {
  const token = await prepare();
  await signIn(page);

  // Primer acceso sin dispositivos: Primeros pasos, con su ruta y su marco, sin el menú de la app.
  await expect(page).toHaveURL(/\/onboarding$/);
  await expect(steps(page)).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Principal" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /menú/i })).toHaveCount(0);
  await expect(steps(page).getByRole("button", { name: /Instala Forge/ })).toBeDisabled();
  await expect(page.getByRole("heading", { level: 1, name: "Antes de empezar" })).toBeVisible();
  await page.getByRole("button", { name: "Entendido, continuar" }).click();

  // Instala Forge: «Continuar» bloqueado mientras se espera al dispositivo.
  await expect(
    page.getByRole("heading", { level: 1, name: "Instala Forge en tu dispositivo" }),
  ).toBeVisible();
  await expectInstallGuide(page.locator("main"));
  const waiting = page.getByRole("button", { name: "Esperando a tu dispositivo…" });
  await expect(waiting).toBeDisabled();
  await expect(steps(page).getByRole("button", { name: /Instala Forge/ })).not.toContainText("✓");

  // El CLI se registra y envía su primer heartbeat: el paso se completa solo.
  const device = await registerDevice(token, "Portátil de Marta");
  const today = madridDay(new Date());
  await heartbeat(token, device, { since: monthStart(today), doneAt: null });
  await expect(page.getByText("Portátil de Marta conectado.")).toBeVisible();
  await expect(page.getByText("Claude Code 2.1.341")).toBeVisible();
  await expect(steps(page).getByRole("button", { name: /Instala Forge/ })).toContainText("✓");
  await page.getByRole("button", { name: "Continuar" }).click();

  // Conecta Redmine: la clave ya existe para el servidor (en local, sin Redmine, no hace falta), así
  // que el paso sale hecho sin pedirla.
  await expect(page.getByRole("heading", { level: 1, name: "Conecta Redmine" })).toBeVisible();
  await expect(steps(page).getByRole("button", { name: /Conecta Redmine/ })).toContainText("✓");
  await page.getByRole("button", { name: "Continuar" }).click();

  // Tu mes: la recuperación llena la tira y, al acabar, lleva al primer día.
  await expect(page.getByRole("heading", { level: 1, name: "Recuperando tu mes" })).toBeVisible();
  const ingest = (await api("/v1/ingest/events", {
    token,
    method: "POST",
    body: JSON.stringify({ events: [event(device, new Date(Date.now() - 60_000), "main")] }),
  })) as { accepted: number };
  expect(ingest.accepted).toBe(1);
  await expect(page.getByText("1 día con actividad por ahora")).toBeVisible({ timeout: 90_000 });
  await heartbeat(token, device, { since: monthStart(today), doneAt: new Date().toISOString() });
  await expect(
    page.getByRole("heading", { level: 1, name: "Tu mes, listo para revisar" }),
  ).toBeVisible();
  await expect(steps(page).getByRole("button", { name: /Tu mes/ })).toContainText("✓");
  await page.getByRole("link", { name: "Revisar el primer día" }).click();
  await expect(page).toHaveURL(new RegExp(`/timesheet\\?day=${today}`));

  // Otro dispositivo, desde Ajustes: la misma guía que en Primeros pasos.
  await page.goto("/settings?tab=devices");
  await page.getByRole("button", { name: "Añadir dispositivo" }).click();
  await expectInstallGuide(page.getByRole("dialog", { name: "Añadir un dispositivo" }));
});

test("«Terminar más tarde» lleva a Tu trabajo, que recuerda los pasos que faltan", async ({
  page,
}) => {
  await prepare();
  await signIn(page);
  await expect(page).toHaveURL(/\/onboarding$/);
  await page.getByRole("button", { name: "Terminar más tarde" }).click();

  await expect(page.getByRole("navigation", { name: "Principal" })).toBeVisible();
  await expect(page.getByText("Te faltan 3 de los 4 primeros pasos.")).toBeVisible();
  await expect(
    page.getByText("Sin Forge en ningún dispositivo, tu mes seguirá en blanco."),
  ).toBeVisible();

  // Pospuesto: Tu trabajo ya no abre Primeros pasos, pero el recordatorio lleva a ellos.
  await page.reload();
  await expect(page).not.toHaveURL(/\/onboarding/);
  await page.getByRole("link", { name: "Seguir con los primeros pasos" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Antes de empezar" })).toBeVisible();

  // Sin dispositivos, Ajustes enseña la misma guía en la página.
  await page.goto("/settings?tab=devices");
  await expectInstallGuide(page.locator("main"));
});

// Los pasos y los fallos se contestan desde el navegador: no siembran nada.
const answerSteps = (page: Page, done: Record<string, boolean>) =>
  page.route("**/v1/me", async (route) => {
    const response = await route.fetch();
    const steps = { intro: false, install: false, redmine: true, month: false, ...done };
    const onboarding = { steps, pending: 1, dismissed: true };
    await route.fulfill({ response, json: { ...(await response.json()), onboarding } });
  });
const down = (route: Route) =>
  route.fulfill({
    status: 500,
    contentType: "application/problem+json",
    body: JSON.stringify({ type: "about:blank", title: "Fallo de prueba", status: 500 }),
  });

/** Una lectura que da 500 hasta `recover`; después contesta `json`. */
const failing = async (page: Page, path: string, json: unknown) => {
  let broken = true;
  await page.route(
    (url) => url.pathname === path,
    (route) => (broken ? down(route) : route.fulfill({ json })),
  );
  return {
    recover: () => {
      broken = false;
    },
  };
};

test("«Tu mes» no dice que no haya uso si no pudo leer los días", async ({ page }) => {
  await answerSteps(page, { intro: true, install: true, month: true });
  const days = await failing(page, "/v1/me/timesheets", { days: [] });
  await signIn(page);
  await page.getByRole("navigation", { name: "Principal" }).waitFor();
  await page.goto("/onboarding");
  const title = page.getByRole("heading", { level: 1 });
  await expect(page.getByText("No se pudieron cargar los días del mes.")).toBeVisible();
  await expect(title).toHaveText("Tu mes");
  await expect(page.getByText(/No hay uso|0 días/)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Ir a Tu trabajo" })).toBeVisible();
  days.recover();
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(title).toHaveText("Tu mes, listo para revisar");
  await expect(page.getByText(/^No hay uso de IA este mes/)).toBeVisible();
});

test("con Forge instalado, no poder leer los dispositivos se dice y no impide seguir", async ({
  page,
}) => {
  await answerSteps(page, { intro: true, install: true });
  const devices = await failing(page, "/v1/me/devices", { items: [] });
  await signIn(page);
  await page.getByRole("navigation", { name: "Principal" }).waitFor();
  await page.goto("/onboarding");
  await steps(page)
    .getByRole("button", { name: /Instala Forge/ })
    .click();
  await expect(page.getByText("No se pudieron cargar tus dispositivos.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Esperando a tu dispositivo…" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Continuar" })).toBeEnabled();
  devices.recover();
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(page.getByText("No se pudieron cargar tus dispositivos.")).toHaveCount(0);
});

test("si no se guarda «Entendido, continuar» o «Terminar más tarde», se dice", async ({ page }) => {
  await answerSteps(page, {});
  await page.route("**/v1/me/onboarding", down);
  await signIn(page);
  await page.getByRole("navigation", { name: "Principal" }).waitFor();
  await page.goto("/onboarding");
  const failure = page.getByText("Fallo de prueba", { exact: true });
  for (const name of ["Entendido, continuar", "Terminar más tarde"]) {
    await page.reload();
    await page.getByRole("button", { name }).click();
    await expect(failure).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Antes de empezar");
  }
});
