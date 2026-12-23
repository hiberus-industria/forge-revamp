// Aceptación de P2.4c (docs/phases/phase-2.md): Primeros pasos con la usuaria de prueba del realm de
// desarrollo, contra `make dev`. El CLI se simula con la API: alta del dispositivo, heartbeat e
// ingesta. Ver e2e/README.md.
import { expect, type Locator, type Page, test } from "@playwright/test";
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
