// Aceptación de P5.4d (docs/phases/phase-5.md): un manager llega a la semana de quien ha usado IA sin
// entregar ninguna issue, desde Equipo y desde «Buscar» (D92, D191), e Issues abre por lo más
// reciente. Contra `make dev`; ver e2e/README.md. No siembra nada: las respuestas salen del navegador.
import { expect, type Page, test } from "@playwright/test";
import type { components } from "../src/api/schema.gen.ts";
import { USER } from "./seed.ts";

type Schemas = components["schemas"];

const none = { median: null, sample: 0 };
const CARLA = "0193e2e0-0000-7000-8000-000000000941";
const team: Schemas["TeamDashboard"] = {
  from: "2026-10",
  to: "2026-12",
  today: "2026-12-18",
  status: "open",
  previous: null,
  minSample: 10,
  delivered: 0,
  facets: { clients: [], toolKinds: [], persons: [] },
  findings: [],
  types: [],
  tools: [],
  persons: {
    type: "Feature",
    rows: [
      {
        id: CARLA,
        name: "Carla Prueba",
        delivered: 0,
        reference: false,
        medianCostEur: null,
        durationDays: none,
        reviewRounds: none,
        highContextSessions: null,
        maxEffortShare: null,
        highCost: false,
        manyHighContext: false,
      },
    ],
  },
};

const issue = (n: number, title: string, lastUseAt: string, costEur: string) => ({
  id: `0193e2e0-0000-7000-8000-00000000095${n}`,
  repository: "github.com/hiberus/picking",
  number: n,
  title,
  type: "Feature",
  projectId: null,
  state: "open" as const,
  delivered: false,
  closedAt: null,
  lastUseAt,
  costEur,
  myCostEur: costEur,
  totalCostEur: costEur,
  sessions: 1,
  highContextSessions: 0,
  persons: [],
  trace: [],
  milestones: { branchCreatedAt: null, readyAt: null, firstReviewAt: null, mergedAt: null },
  normal: { costEur: none, durationDays: none },
  timesNormal: null,
  expensive: false,
  note: null,
});
const issues: Schemas["WorkItemsList"] = {
  from: "2026-12",
  to: "2026-12",
  today: "2026-12-18",
  calendar: { from: "2026-11-30", to: "2026-12-18" },
  inProgress: 2,
  delivered: 0,
  facets: { types: ["Feature"], projects: [] },
  // Como las da la API: de más a menos coste.
  items: [
    issue(1, "La cara de hace dos semanas", "2026-12-04T09:00:00.000Z", "80.000000"),
    issue(2, "La barata de hoy", "2026-12-18T09:00:00.000Z", "0.500000"),
  ],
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

test("sin ninguna entregada, Equipo enseña a quien ha usado IA y abre su semana", async ({
  page,
}) => {
  await signIn(page);
  await answer(page, "/v1/dashboards/team", team);
  await page.goto("/team");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Aún no hay issues entregadas",
  );
  await expect(page.getByRole("heading", { name: "Feature por persona" })).toBeVisible();
  const people = page.getByRole("list", { name: "Personas sin cifras todavía" });
  await expect(people.getByRole("listitem")).toContainText("0 de 10");
  await people.getByRole("link", { name: "Carla Prueba" }).click();
  await expect(page).toHaveURL(new RegExp(`/\\?person=${CARLA}$`));
});

test("«Buscar» lleva a la semana de quien no ha entregado ninguna issue", async ({ page }) => {
  await signIn(page);
  await answer(page, "/v1/dashboards/team", team);
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Buscar" });
  await dialog.getByRole("combobox").fill("carla");
  await dialog.getByRole("option", { name: "Carla Prueba" }).click();
  await expect(page).toHaveURL(new RegExp(`/\\?person=${CARLA}$`));
});

test("Issues abre por lo más reciente, no por lo más caro", async ({ page }) => {
  await signIn(page);
  await answer(page, "/v1/dashboards/work-items", issues);
  await page.goto("/work-items");
  const titles = page.getByRole("link", { name: /^La (cara|barata)/ });
  await expect(titles).toHaveText(["La barata de hoy", "La cara de hace dos semanas"]);
});
