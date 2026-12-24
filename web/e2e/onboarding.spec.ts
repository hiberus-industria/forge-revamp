// Aceptación de P2.4c (docs/phases/phase-2.md): Primeros pasos con la usuaria de prueba del realm de
// desarrollo, contra `make dev`. El CLI se simula con la API: alta del dispositivo y heartbeat. Ver
// e2e/README.md.
import { expect, type Locator, type Page, type Route, test } from "@playwright/test";
import { heartbeat, prepare, registerDevice, toolStatus, USER } from "./seed.ts";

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
  await heartbeat(token, device, [
    toolStatus("claude_code", "2.1.341"),
    toolStatus("codex", "0.151.0"),
    toolStatus("opencode", "2.4.6", { detected: false }),
  ]);
  await expect(page.getByText("Portátil de Marta conectado.")).toBeVisible();
  await expect(
    page.getByRole("list", { name: "Herramientas detectadas" }).getByRole("listitem"),
  ).toHaveText(["Claude Code 2.1.341", "Codex 0.151.0"]);
  await expect(steps(page).getByRole("button", { name: /Instala Forge/ })).toContainText("✓");
  await page.getByRole("button", { name: "Continuar" }).click();

  // Conecta Redmine, el último: en local no hay Redmine, así que sale hecho y ya no hay nada que dejar
  // para más tarde.
  await expect(page.getByRole("heading", { level: 1, name: "Conecta Redmine" })).toBeVisible();
  await expect(steps(page).getByRole("button")).toHaveCount(3);
  await expect(steps(page).getByRole("button", { name: /Conecta Redmine/ })).toContainText("✓");
  await expect(page.getByRole("button", { name: /más tarde/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Ir a Tu trabajo" }).click();
  await expect(page.getByRole("navigation", { name: "Principal" })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText(/primeros pasos/)).toHaveCount(0);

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
  await expect(page.getByText("Te faltan 2 de los 3 primeros pasos.")).toBeVisible();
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
    const steps = { intro: false, install: false, redmine: true, ...done };
    const pending = Object.values(steps).filter((s) => !s).length;
    const onboarding = { steps, pending, dismissed: true };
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

test("sin clave de Redmine, «Lo haré más tarde» lleva a Tu trabajo sin guardar nada", async ({
  page,
}) => {
  await answerSteps(page, { intro: true, install: true, redmine: false });
  await page.route("**/v1/me/credentials/redmine", (route) =>
    route.fulfill({
      status: 404,
      contentType: "application/problem+json",
      body: JSON.stringify({ type: "about:blank", title: "Sin clave", status: 404 }),
    }),
  );
  let saved = 0;
  await page.route("**/v1/me/onboarding", (route) => {
    saved += 1;
    return route.continue();
  });
  await signIn(page);
  await page.getByRole("link", { name: "Seguir con los primeros pasos" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Conecta Redmine" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Terminar más tarde" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Ir a Tu trabajo" })).toBeDisabled();
  await page.getByRole("button", { name: "Lo haré más tarde" }).click();
  await expect(page.getByText("Te falta 1 de los 3 primeros pasos.")).toBeVisible();
  expect(saved).toBe(0);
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
