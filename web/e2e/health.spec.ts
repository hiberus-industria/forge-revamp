// Aceptación de P2.4d (docs/phases/phase-2.md): un manager pide una relectura desde Salud y ve su
// avance; sin rol de manager, Salud no está en el menú. Contra `make dev`; ver e2e/README.md.
import { expect, type Page, test } from "@playwright/test";
import type { components } from "../src/api/schema.gen.ts";
import { heartbeat, NON_MANAGER, prepare, registerDevice, toolStatus, USER } from "./seed.ts";

const signIn = async (page: Page, user: { username: string; password: string }) => {
  await page.goto("/");
  await page.locator("#username").fill(user.username);
  await page.locator("#password").fill(user.password);
  await page.locator("#kc-login").click();
};

test("un manager pide una relectura desde Salud y ve «0 de N dispositivos»", async ({ page }) => {
  const token = await prepare();
  // Un dispositivo de la manager con Claude Code, instalado.
  const device = await registerDevice(token, "Portátil de Marta");
  await heartbeat(token, device);

  await signIn(page, USER);
  const nav = page.getByRole("navigation", { name: "Principal" });
  await nav.getByRole("link", { name: /Salud/ }).click();
  await expect(page).toHaveURL(/\/health$/);
  await expect(page.getByRole("heading", { level: 2, name: "Relecturas" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "Servidor" })).toBeVisible();

  await page.getByRole("button", { name: "Pedir relectura" }).click();
  const form = page.getByRole("form", { name: "Pedir relectura" });
  // Se puede releer cualquiera, también Copilot en VS Code: todas van al diario (D104).
  await form.getByLabel("Herramienta").selectOption({ label: "Copilot en VS Code" });
  await form.getByLabel("Herramienta").selectOption("claude_code");
  await form.getByLabel("Versión").fill("2.1.341");
  await form.getByLabel("Qué se arregla").fill("Prueba e2e de relectura");
  await form.getByRole("button", { name: "Pedir" }).click();

  await expect(page.getByText(/^Relectura pedida\./).first()).toBeVisible();
  const row = page.getByRole("button").filter({ hasText: "Prueba e2e de relectura" }).first();
  await expect(row).toContainText("Claude Code 2.1.341, desde el 1");
  await expect(row).toContainText(/0 de [1-9]\d*/);
});

// Aceptación de P4.4b (D104): lo que manda el heartbeat, en Salud y en Ajustes, con qué hacer.
test("una herramienta que no envía telemetría es el titular de Salud y de Ajustes", async ({
  page,
}) => {
  const token = await prepare();
  const device = await registerDevice(token, "Portátil de Marta");
  const since = new Date(Date.now() - 26 * 3_600_000).toISOString();
  await heartbeat(token, device, [
    toolStatus("claude_code", "2.1.341", {
      state: "missing_calls",
      reason: "no_tokens",
      since,
    }),
    toolStatus("copilot_cli", "1.0.71", { state: "no_telemetry", reason: "managed", since }),
    toolStatus("codex", "0.151.0", { lastUseAt: new Date().toISOString() }),
    toolStatus("opencode", "2.4.6", { state: "no_telemetry", reason: "config_missing", since }),
  ]);

  await signIn(page, USER);
  await page.locator("h1").first().waitFor();
  await page.goto("/health");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    /^No llega la telemetría de opencode en el Portátil de Marta de .+ desde el /,
  );
  await page.getByRole("button", { name: /^opencode 2\.4\.6/ }).click();
  await expect(page.getByText("Se repara en él con:")).toBeVisible();
  await expect(page.getByRole("button", { name: "Copiar forge doctor --fix" })).toBeVisible();
  await page.getByRole("button", { name: /^Claude Code 2\.1\.341.*Faltan llamadas/ }).click();
  await expect(page.getByText(/^Forge guarda 29 días más .* pide una relectura\.$/)).toBeVisible();

  await page.goto("/settings");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    /^No llega la telemetría de opencode en tu Portátil de Marta desde el /,
  );
  const row = (name: string) => page.getByRole("listitem").filter({ hasText: name });
  await expect(row("opencode 2.4.6")).toContainText("Ejecuta forge doctor --fix en él.");
  await expect(row("Claude Code")).toContainText("Se corrige con una versión nueva de Forge.");
  await expect(row("Copilot CLI")).toContainText("la configura tu empresa");
  await expect(row("Codex 0.151.0")).toContainText("Último uso hace un momento");
  await expect(row("Codex 0.151.0")).toContainText(
    /En la terminal va con tu cuenta: 0\s€ para Hiberus\. Su tarifa API se ve en Proyectos\./,
  );
});

// Aceptación de P5.5b (D218). La respuesta sale del navegador: no siembra nada.
test("los usos rechazados son el titular si no hay nada más urgente, sin sumar al menú", async ({
  page,
}) => {
  const report: components["schemas"]["HealthReport"] = {
    generatedAt: new Date().toISOString(),
    counter: 0,
    tools: [],
    resyncs: [],
    rereadableTools: ["claude_code"],
    minCliVersion: "0.5.1",
    devices: [
      {
        id: "0193e2e0-0000-7000-8000-000000000771",
        label: "Portátil",
        os: "windows",
        personName: "Pablo",
        lastSeenAt: new Date().toISOString(),
        problems: [
          { kind: "rejected", usages: [{ toolKind: "claude_code", reason: "clock", count: 2 }] },
        ],
      },
    ],
    chargeCodeIssues: [],
    server: {
      sweeps: [],
      failedJobs: [],
      valuation: { byReason: {}, undecidedModels: 0, unknown: 0 },
      attribution: { unknown: 0 },
      missingPriceProviders: [],
      lastWebhookAt: null,
      missingCalendarYear: null,
    },
  };
  await page.route(
    (url) => url.pathname === "/v1/admin/health",
    (route) => route.fulfill({ json: report }),
  );
  await signIn(page, USER);
  await page.locator("h1").first().waitFor();
  await page.goto("/health");
  await expect(
    page.getByRole("heading", { level: 1, name: "Forge no admitió 2 usos del Portátil de Pablo" }),
  ).toBeVisible();
  const why = "2 de Claude Code: la hora del equipo va adelantada.";
  await expect(page.getByText(why)).toHaveCount(1);
  await page.getByRole("button", { name: /2 usos rechazados/ }).click();
  await expect(page.getByText(why)).toHaveCount(2);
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
