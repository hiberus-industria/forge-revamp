// Aceptación de P3.2b (docs/phases/phase-3.md): Equipo abre con el hallazgo del periodo y sus trazos
// típicos; un tipo con menos de 10 entregadas sale «sin referencia»; el filtro y la tabla por persona,
// solo para managers, y la API tampoco se los da al resto (D92). Contra `make dev`; ver e2e/README.md.
// Marta (manager) entrega 10 Feature con el contexto lleno; Ana (sin el rol), 10 sin él y 3 Bug.
import { expect, type Page, test } from "@playwright/test";
import {
  API,
  api,
  CATALOG,
  event,
  heartbeat,
  madridDay,
  monthStart,
  NON_MANAGER,
  prepare,
  registerDevice,
  token,
  USER,
  withDb,
} from "./seed.ts";

interface Issue {
  readonly id: string;
  readonly number: number;
  readonly type: "Feature" | "Bug";
}
/** Issues entregadas de prueba, con ids fijos: la siembra se puede repetir y se borra al acabar. */
const issues = (from: number, count: number, type: Issue["type"]): Issue[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `0193e2e0-0000-7000-8000-00000000${from + i}`,
    number: from + i,
    type,
  }));
const FULL = issues(1200, 10, "Feature");
const EASY = issues(1220, 10, "Feature");
const BUGS = issues(1240, 3, "Bug");
const ALL = [...FULL, ...EASY, ...BUGS];

let marta: { id: string };
let ana: { id: string };

const refresh = () =>
  withDb(async (db) => {
    for (const view of ["mv_call_stats", "mv_session_stats", "mv_work_units"]) {
      await db.query(`REFRESH MATERIALIZED VIEW reporting.${view}`);
    }
  });

/** Tres llamadas en la rama de cada issue; con `full`, por encima del 70 % de contexto y más caras. */
const work = async (
  user: { username: string; password: string },
  own: readonly Issue[],
  full: boolean,
): Promise<{ id: string }> => {
  const accessToken = await prepare(user);
  const me = (await api("/v1/me", { token: accessToken })) as { id: string };
  const device = await registerDevice(accessToken, `Equipo de ${user.username}`);
  const now = new Date();
  await heartbeat(accessToken, device, {
    since: monthStart(madridDay(now)),
    doneAt: now.toISOString(),
  });
  const events = own.flatMap((issue) =>
    [3, 2, 1].map((minutes) => {
      const e = event(device, new Date(now.getTime() - minutes * 60_000), `${issue.number}-e2e`);
      return {
        ...e,
        reported: { ...e.reported, costUsd: full ? 0.15 : 0.05 },
        contextLimit: full ? 70_000 : 200_000,
      };
    }),
  );
  await api("/v1/ingest/events", {
    token: accessToken,
    method: "POST",
    body: JSON.stringify({ events }),
  });
  return me;
};

const removeIssues = () =>
  withDb((db) =>
    db.query("DELETE FROM catalog.work_items WHERE id = ANY($1::uuid[])", [ALL.map((i) => i.id)]),
  );

test.beforeAll(async () => {
  // El catálogo de prueba (repositorio y tarea) lo siembra `prepare` de Marta.
  await prepare(USER);
  await withDb(async (db) => {
    for (const issue of ALL) {
      await db.query(
        `INSERT INTO catalog.work_items (id, repository_id, number, title, type, state, state_reason,
           closed_at, charge_code_id, updated_at)
         VALUES ($1, $2, $3, $4, $5, 'closed', 'completed', now(), $6, now())
         ON CONFLICT (id) DO UPDATE SET closed_at = now()`,
        [
          issue.id,
          CATALOG.repository.id,
          issue.number,
          `Entrega ${issue.number}`,
          issue.type,
          CATALOG.login.id,
        ],
      );
    }
  });
  marta = await work(USER, FULL, true);
  ana = await work(NON_MANAGER, [...EASY, ...BUGS], false);
  await expect
    .poll(
      () =>
        withDb(async (db) => {
          const { rows } = await db.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM attribution.attributions a
             JOIN valuation.valuations v ON v.usage_event_id = a.usage_event_id
             WHERE a.work_item_id = ANY($1::uuid[])`,
            [ALL.map((i) => i.id)],
          );
          return rows[0]?.n ?? 0;
        }),
      { timeout: 120_000, intervals: [2_000] },
    )
    .toBe(ALL.length * 3);
  await refresh();
});

test.afterAll(async () => {
  await prepare(USER);
  await prepare(NON_MANAGER);
  await removeIssues();
  await refresh();
});

const open = async (page: Page, user: { username: string; password: string }, path = "/team") => {
  await page.goto("/");
  await page.locator("#username").fill(user.username);
  await page.locator("#password").fill(user.password);
  await page.locator("#kc-login").click();
  await expect(page.getByRole("navigation", { name: "Principal" })).toBeVisible();
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    /^Las sesiones con el contexto lleno cuestan \d+,\d veces más$/,
  );
};

test("un manager ve el hallazgo, las vistas y la comparación entre personas", async ({ page }) => {
  await open(page, USER);
  const pair = page.getByRole("list", { name: "Dos Feature típicas, día a día" });
  await expect(pair.getByText("Feature con el contexto lleno")).toBeVisible();
  await expect(pair.getByText("Feature sin contexto lleno")).toBeVisible();

  // Un tipo por debajo de 10 no tiene columna: sin referencia y con lo que le falta.
  const byType = page.getByRole("table", { name: "Por tipo de issue" });
  await expect(byType.getByRole("columnheader", { name: /^Feature/ })).toBeVisible();
  await expect(byType.getByRole("columnheader", { name: /^Bug/ })).toHaveCount(0);
  await expect(page.getByText("Aún sin referencia: Bug, 3 de 10.")).toBeVisible();
  await expect(page.getByRole("table", { name: "Por herramienta" })).toContainText("Claude Code");

  const people = page.getByRole("table", { name: "Feature por persona" });
  await expect(people.getByRole("link", { name: /^Marta/ })).toBeVisible();
  await expect(people.getByRole("link", { name: /^Ana/ })).toBeVisible();

  // Los filtros van en la URL; por persona quedan sus 10 y ya no hay con qué comparar.
  const pickPerson = async (option: string | RegExp) => {
    await page.getByRole("button", { name: /^Persona: / }).click();
    await page.getByRole("menuitemradio", { name: option }).click();
  };
  await pickPerson(/^Marta/);
  await expect(page).toHaveURL(new RegExp(`person=${marta.id}`));
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/^Una Feature cuesta/);
  await pickPerson("Todo el equipo");

  await people.getByRole("link", { name: /^Ana/ }).click();
  await expect(page).toHaveURL(new RegExp(`/\\?person=${ana.id}$`));
});

test("sin rol de manager, el agregado sin personas, ni en la pantalla ni en la API", async ({
  page,
}) => {
  // Con `?person=` en la URL se ignora: ni filtra ni falla.
  await open(page, NON_MANAGER, `/team?person=${marta.id}`);
  await expect(page.getByRole("table", { name: "Por tipo de issue" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Persona: / })).toHaveCount(0);
  await expect(page.getByRole("table", { name: "Feature por persona" })).toHaveCount(0);
  await expect(page.getByText("Marta")).toHaveCount(0);

  const accessToken = await token(NON_MANAGER);
  const body = JSON.stringify(await api("/v1/dashboards/team", { token: accessToken }));
  expect(body).toContain('"persons":null');
  for (const secret of [marta.id, ana.id, "Marta"]) expect(body).not.toContain(secret);
  const forbidden = await fetch(`${API}/v1/dashboards/team?personId=${marta.id}`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  expect(forbidden.status).toBe(403);
});
