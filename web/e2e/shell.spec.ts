// El menú, los filtros y las ayudas en cada tamaño (DESIGN.md › Layout): la barra se pliega y lo
// recuerda; en el móvil, el menú y los filtros son paneles y las ayudas se abren al tocar. Contra
// `make dev`; ver e2e/README.md. No siembra nada: vale con cualquier dato.
import { devices, expect, type Page, test } from "@playwright/test";
import { USER } from "./seed.ts";

const signIn = async (page: Page, path: string) => {
  await page.goto("/");
  await page.locator("#username").fill(USER.username);
  await page.locator("#password").fill(USER.password);
  await page.locator("#kc-login").click();
  await page.locator("h1").first().waitFor();
  await page.goto(path);
};
const menu = (page: Page) => page.getByRole("navigation", { name: "Principal" });

test("la barra se pliega con el botón o con Ctrl B y se queda como estaba", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, "/team");
  await expect(menu(page)).toHaveAttribute("data-state", "expanded");
  await page.getByRole("button", { name: "Plegar el menú" }).click();
  await expect(menu(page)).toHaveAttribute("data-state", "collapsed");
  // Plegada, cada sección se sigue llamando igual.
  await expect(menu(page).getByRole("link", { name: "Equipo" })).toBeVisible();
  // Y nada se sale: ni la barra ni la página se desplazan en horizontal.
  const spills = await menu(page).evaluate((nav) =>
    [nav, ...nav.querySelectorAll("*")].some(
      (el) =>
        /(auto|scroll)/.test(getComputedStyle(el).overflowX) && el.scrollWidth > el.clientWidth + 1,
    ),
  );
  expect(spills).toBe(false);
  await page.reload();
  await expect(menu(page)).toHaveAttribute("data-state", "collapsed");
  await page.keyboard.press("Control+b");
  await expect(menu(page)).toHaveAttribute("data-state", "expanded");
});

test("al cambiar de pantalla, la cabecera y el ancho no se mueven", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, "/");
  // Con acciones al lado, el titular es más estrecho; el bloque entero no cambia.
  const frame = () =>
    page.locator("main header").evaluate((header) => {
      const r = header.getBoundingClientRect();
      const h1 = getComputedStyle(header.querySelector("h1") as HTMLElement);
      return [r.left, r.right, r.top, r.bottom, h1.fontSize].join(" ");
    });
  await expect(page.locator("main [data-sheet]").first()).toBeVisible();
  const first = await frame();
  for (const name of [
    "Issues",
    "Equipo",
    "Horas",
    "Proyectos",
    "Cierre de mes",
    "Catálogo",
    "Salud",
    "Ajustes",
  ]) {
    const link = menu(page).getByRole("link", { name });
    await link.click();
    await expect(link).toHaveAttribute("aria-current", "page");
    await expect(page.locator("main [data-sheet]").first()).toBeVisible();
    await expect.poll(frame, { message: name }).toBe(first);
  }
});

test("el tema se elige en el menú de la persona y se recuerda", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await signIn(page, "/team");
  const LIGHT = "rgb(236, 240, 232)";
  const DARK = "rgb(20, 26, 41)";
  const paper = page.locator("body");
  await expect(paper).toHaveCSS("background-color", LIGHT);

  const option = (name: string) => page.getByRole("menuitemradio", { name });
  const openThemes = async () => {
    await menu(page).getByRole("button").last().click();
    await page.getByRole("menuitem", { name: "Tema" }).click();
  };
  await openThemes();
  await expect(option("Sistema")).toBeChecked();
  // Elegir no cierra el menú: se ve el efecto y se puede probar otro.
  await option("Claro").click();
  await expect(option("Claro")).toBeChecked();
  await option("Oscuro").click();
  await expect(option("Oscuro")).toBeChecked();
  await expect(paper).toHaveCSS("background-color", DARK);

  // Se queda al recargar, y las demás pestañas lo siguen.
  await page.reload();
  await expect(paper).toHaveCSS("background-color", DARK);
  const other = await page.context().newPage();
  await other.emulateMedia({ colorScheme: "dark" });
  await other.goto("/team");
  await openThemes();
  await expect(option("Oscuro")).toBeChecked();
  await option("Claro").click();
  await expect(other.locator("body")).toHaveCSS("background-color", LIGHT);

  // «Sistema» vuelve a seguir al sistema.
  await option("Sistema").click();
  await expect(other.locator("body")).toHaveCSS("background-color", DARK);
  await expect(paper).toHaveCSS("background-color", LIGHT);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(paper).toHaveCSS("background-color", DARK);
});

test("Ctrl K lleva a cualquier pantalla", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, "/team");
  await page.locator("h1").waitFor();
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog", { name: "Buscar" }).getByRole("combobox").fill("catal");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/catalog$/);
});

test.describe("en el móvil", () => {
  const { viewport, hasTouch, isMobile } = devices["Pixel 7"];
  test.use({ viewport, hasTouch, isMobile });

  test("el menú y los filtros son paneles", async ({ page }) => {
    await signIn(page, "/team");
    await expect(menu(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Abrir el menú" }).tap();
    await menu(page).getByRole("link", { name: "Issues" }).tap();
    await expect(page).toHaveURL(/\/work-items$/);
    await expect(menu(page)).toHaveCount(0);

    await page.getByRole("button", { name: "Filtros" }).tap();
    const panel = page.getByRole("dialog", { name: "Filtros" });
    await expect(panel.getByLabel("Tipo")).toBeVisible();
    await panel.getByRole("button", { name: "Hecho" }).tap();
    await expect(panel).toHaveCount(0);
  });
});
