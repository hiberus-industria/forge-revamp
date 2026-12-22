// Aceptación de P2.4b (docs/phases/phase-2.md): «Horas» y Tu trabajo con la usuaria de prueba del
// realm de desarrollo, contra `make dev`. Ver e2e/README.md.
import { expect, type Page, test } from "@playwright/test";
import { CATALOG, type Seeded, seed, USER } from "./seed.ts";

let days: Seeded;

test.beforeAll(async () => {
  days = await seed();
});

const signIn = async (page: Page) => {
  await page.goto("/");
  await page.locator("#username").fill(USER.username);
  await page.locator("#password").fill(USER.password);
  await page.locator("#kc-login").click();
  await expect(page.getByRole("navigation", { name: "Principal" })).toBeVisible();
};

/** La imputación corre en el worker tras la ingesta: se recarga hasta que aparece. */
const untilVisible = async (page: Page, text: string | RegExp) => {
  await expect(async () => {
    await page.reload();
    await expect(page.getByText(text).first()).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 90_000, intervals: [2_000] });
};

const weekday = (iso: string) =>
  new Intl.DateTimeFormat("es-ES", { weekday: "long", timeZone: "UTC" }).format(
    new Date(`${iso}T12:00:00Z`),
  );
const dayNumber = (iso: string) => Number(iso.slice(8, 10));

const mark = (page: Page, group: string) =>
  page.getByRole("checkbox", { name: `Marcar ${group}`, exact: true });

/** Deja marcado solo ese grupo y lo asigna con la única acción de la lista. */
const assign = async (page: Page, group: string, search: string, option: RegExp) => {
  for (const box of await page.getByRole("checkbox", { name: /^Marcar (?!todo)/ }).all()) {
    if (await box.isChecked()) await box.click();
  }
  await mark(page, group).click();
  await page.getByRole("button", { name: `Asignar ${group} a una tarea o issue` }).click();
  await page.getByRole("combobox", { name: "Tareas e issues" }).fill(search);
  await page.getByRole("option", { name: option }).click();
};

test("revisar, asignar por grupo y confirmar un día; el día siguiente no lo recuerda", async ({
  page,
}) => {
  const { yesterday, today } = days;
  const task = `#${CATALOG.login.number} ${CATALOG.login.name}`;
  const reports = `#${CATALOG.reports.number} ${CATALOG.reports.name}`;
  await signIn(page);

  // Un uso con issue y tarea aparece ya en la línea de su tarea.
  await page.goto(`/timesheet?day=${yesterday}`);
  await untilVisible(page, task);
  await expect(
    page.getByText(`Issue #${CATALOG.issueWithTask.number}`, { exact: true }),
  ).toBeVisible();

  // Una issue con el campo «Redmine» que no vale sale en «Sin tarea» con su aviso (D67).
  await expect(
    page.getByText(`la issue #${CATALOG.issueClosedTask.number} no tiene tarea Redmine`),
  ).toBeVisible();

  // Con un día sin confirmar, el contador de Horas y la acción principal de Tu trabajo llevan a él.
  await expect(page.getByRole("link", { name: /Horas\s*1 día/ })).toBeVisible({ timeout: 70_000 });
  await page.getByRole("link", { name: "Tu trabajo" }).click();
  const action = page.getByRole("link", {
    name: new RegExp(`^Confirmar el ${weekday(yesterday)}\\s${dayNumber(yesterday)}$`),
  });
  await expect(action).toBeVisible();
  await action.click();
  await expect(page).toHaveURL(new RegExp(`/timesheet\\?day=${yesterday}`));

  // Dos usos en `main` forman un grupo «Sin tarea»: se asigna el grupo entero.
  await expect(page.getByText("2 llamadas")).toBeVisible();
  await assign(page, "main", CATALOG.reports.number, new RegExp(`^${reports}`));
  await expect(page.getByText(reports, { exact: true })).toBeVisible();
  await expect(page.getByText("A mano", { exact: true })).toBeVisible();
  // Al responder, queda marcado lo siguiente.
  await expect(mark(page, `${CATALOG.issueClosedTask.number}-informes`)).toBeChecked();
  await assign(
    page,
    `${CATALOG.issueClosedTask.number}-informes`,
    CATALOG.login.number,
    new RegExp(`^${task}`),
  );

  // Confirmar: el día queda confirmado y, al recargar, la asignación no se mueve.
  const confirm = page.getByRole("button", { name: "Confirmar y enviar a Redmine" });
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(page.getByText(/^Confirmado/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/^Confirmado/)).toBeVisible();
  await expect(page.getByText(reports, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reabrir día" })).toBeVisible();

  // Al día siguiente, un uso en ese mismo repo vuelve a salir «Sin tarea» (no se recuerda, D85)…
  await page.goto(`/timesheet?day=${today}`);
  await untilVisible(page, "Sin tarea");
  await expect(
    page.getByRole("button", { name: "Asignar main a una tarea o issue" }),
  ).toBeVisible();

  // …y la tarea recién usada sale la primera en el selector.
  await page.getByRole("button", { name: "Asignar main a una tarea o issue" }).click();
  await expect(page.getByRole("option").first()).toContainText(reports);
});
