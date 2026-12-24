// Aceptación de P5.4c (docs/phases/phase-5.md): en Horas, solo lo que Redmine rechaza va en rojo, y
// quitar la clave de Redmine se confirma en un diálogo. Contra `make dev`; ver e2e/README.md. No
// siembra nada: las respuestas salen del navegador, y ninguna petición de la clave llega a la API.
import { expect, type Page, test } from "@playwright/test";
import type { components } from "../src/api/schema.gen.ts";
import { USER } from "./seed.ts";

type Schemas = components["schemas"];
type Line = Schemas["TimesheetDay"]["lines"][number];

const KEY = "/v1/me/credentials/redmine";
const key: Schemas["RedmineKey"] = {
  login: "marta",
  last4: "9f3c",
  invalid: false,
  updatedAt: "2026-12-01T08:00:00Z",
  lastExportAt: null,
};

const signIn = async (page: Page) => {
  await page.goto("/");
  await page.locator("#username").fill(USER.username);
  await page.locator("#password").fill(USER.password);
  await page.locator("#kc-login").click();
  await page.locator("h1").first().waitFor();
};
const answer = (page: Page, path: string, json: unknown) =>
  page.route(
    (url) => url.pathname === path,
    (route) => route.fulfill({ json }),
  );

const DAY = "2026-12-16";
const line = (n: number, errorKind: "transient" | "rejected" | null): Line => ({
  id: `0193e2e0-0000-7000-8000-00000000092${n}`,
  chargeCode: {
    id: `0193e2e0-0000-7000-8000-00000000093${n}`,
    number: `490${n}`,
    name: `Tarea ${n}`,
    projectName: "Picking",
    clientName: "Acme",
    usable: true,
  },
  minutesSuggested: 60,
  minutesFinal: null,
  minutes: 60,
  uses: 3,
  costEur: "1.500000",
  origins: [],
  export: errorKind
    ? { status: "failed", errorKind, error: "Tarea cerrada", sentAt: null }
    : { status: "sent", errorKind: null, error: null, sentAt: "2026-12-16T16:05:00Z" },
});

const showDay = async (page: Page, status: "retrying" | "failed", lines: Line[]) => {
  const day: Schemas["TimesheetDay"] = {
    day: DAY,
    status: "confirmed",
    confirmedAt: "2026-12-16T16:00:00Z",
    periodClosed: false,
    version: "1",
    uses: 6,
    lines,
    unassigned: { uses: 0, groups: [] },
    export: status,
    newSinceConfirm: { uses: 0, unresolved: 0 },
    workday: {
      kind: "regular",
      hours: 8.5,
      trackerHours: 0,
      linesMinutes: 120,
      remainingMinutes: 390,
    },
  };
  const summary: Schemas["TimesheetDaySummary"] = {
    day: DAY,
    status: "confirmed",
    uses: 6,
    unresolved: 0,
    minutes: 120,
    workHours: 8.5,
    export: status,
  };
  await answer(page, KEY, key);
  await answer(page, "/v1/me/timesheets", { days: [summary] });
  await answer(page, `/v1/me/timesheets/${DAY}`, day);
  await page.goto(`/timesheet?day=${DAY}`);
};
const unsent = (page: Page) => page.getByText("No enviada");

test("un envío que Forge repite solo no se da por rechazado ni va en rojo", async ({ page }) => {
  await signIn(page);
  await showDay(page, "retrying", [line(1, null), line(2, "transient")]);
  await expect(page.locator("header p")).toHaveText("Confirmado, reintentando el envío a Redmine");
  await expect(unsent(page)).toHaveCount(1);
  await expect(unsent(page)).not.toHaveClass(/text-red-pencil/);
  await expect(page.getByRole("button", { name: "miércoles 16, confirmado" })).toBeVisible();
  await expect(page.getByText("Forge lo reintenta cada hora")).toBeVisible();
  await expect(page.getByText(/Redmine no ac/)).toHaveCount(0);
});

test("con algo rechazado, el día lo dice y solo esa línea va en rojo", async ({ page }) => {
  await signIn(page);
  await showDay(page, "failed", [line(1, "transient"), line(2, "rejected")]);
  await expect(page.locator("header p")).toHaveText(
    "Confirmado, pero Redmine no aceptó parte de las horas",
  );
  await expect(unsent(page)).toHaveCount(2);
  await expect(unsent(page).nth(0)).not.toHaveClass(/text-red-pencil/);
  await expect(unsent(page).nth(1)).toHaveClass(/text-red-pencil/);
  await expect(page.getByText("Redmine no acepta 1 tarea.")).toBeVisible();
});

test("quitar la clave se confirma en un diálogo, y cancelarlo no la quita", async ({ page }) => {
  await signIn(page);
  let removals = 0;
  let broken = true;
  let stored = true;
  await page.route(
    (url) => url.pathname === KEY,
    (route) => {
      if (route.request().method() !== "DELETE") {
        return stored ? route.fulfill({ json: key }) : route.fulfill({ status: 404 });
      }
      removals += 1;
      stored = broken;
      return route.fulfill({ status: broken ? 500 : 204 });
    },
  );
  await page.goto("/settings?tab=account");
  const remove = page.getByRole("button", { name: "Quitar", exact: true });
  const dialog = page.getByRole("alertdialog", { name: "Quitar la clave de Redmine" });
  await remove.click();
  await expect(dialog).toContainText("Las horas que confirmes esperarán a que pongas otra.");
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("••••9f3c")).toBeVisible();
  expect(removals).toBe(0);

  // Si falla, se dice y el diálogo sigue ahí para repetirlo.
  await remove.click();
  await dialog.getByRole("button", { name: "Quitar la clave" }).click();
  await expect(page.getByText("No se pudo quitar la clave.", { exact: true })).toBeVisible();
  await expect(dialog).toBeVisible();
  broken = false;
  await dialog.getByRole("button", { name: "Quitar la clave" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("••••9f3c")).toHaveCount(0);
  expect(removals).toBe(2);
});
