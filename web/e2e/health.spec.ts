// Aceptación de P2.4d (docs/phases/phase-2.md): un manager pide una relectura desde Salud y ve su
// avance; sin rol de manager, Salud no está en el menú. Contra `make dev`; ver e2e/README.md.
import { expect, type Page, test } from "@playwright/test";
import {
  heartbeat,
  madridDay,
  monthStart,
  NON_MANAGER,
  prepare,
  registerDevice,
  USER,
} from "./seed.ts";

const signIn = async (page: Page, user: { username: string; password: string }) => {
  await page.goto("/");
  await page.locator("#username").fill(user.username);
  await page.locator("#password").fill(user.password);
  await page.locator("#kc-login").click();
};

test("un manager pide una relectura desde Salud y ve «0 de N dispositivos»", async ({ page }) => {
  const token = await prepare();
  // Un dispositivo de la manager con Claude Code, instalado y con su mes recuperado.
  const device = await registerDevice(token, "Portátil de Marta");
  const today = madridDay(new Date());
  await heartbeat(token, device, { since: monthStart(today), doneAt: new Date().toISOString() });

  await signIn(page, USER);
  const nav = page.getByRole("navigation", { name: "Principal" });
  await nav.getByRole("link", { name: /Salud/ }).click();
  await expect(page).toHaveURL(/\/health$/);
  await expect(page.getByRole("heading", { level: 2, name: "Relecturas" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "Servidor" })).toBeVisible();

  await page.getByRole("button", { name: "Pedir relectura" }).click();
  const form = page.getByRole("form", { name: "Pedir relectura" });
  await form.getByLabel("Herramienta").selectOption("claude_code");
  await form.getByLabel("Versión").fill("2.1.341");
  await form.getByLabel("Qué se arregla").fill("Prueba e2e de relectura");
  await form.getByRole("button", { name: "Pedir" }).click();

  await expect(page.getByText(/^Relectura pedida\./).first()).toBeVisible();
  const row = page
    .getByRole("list", { name: "Relecturas" })
    .getByRole("listitem")
    .filter({ hasText: "Prueba e2e de relectura" })
    .first();
  await expect(row).toContainText("Claude Code 2.1.341, desde el 1");
  await expect(row).toContainText(/0 de [1-9]\d*/);
});

test("sin rol de manager, Salud no está en el menú y la ruta lo explica", async ({ page }) => {
  await signIn(page, NON_MANAGER);
  // Sin dispositivos, `/` abre Primeros pasos (sin menú): se entra directamente en la ruta.
  await page.waitForURL(/\/(onboarding)?$/);
  await page.goto("/health");
  const nav = page.getByRole("navigation", { name: "Principal" });
  await expect(nav).toBeVisible();
  await expect(nav.getByRole("link", { name: "Proyectos" })).toBeVisible();
  await expect(nav.getByRole("link", { name: /Salud/ })).toHaveCount(0);
  await expect(
    page.getByRole("heading", { level: 1, name: "Salud es para managers" }),
  ).toBeVisible();
});
