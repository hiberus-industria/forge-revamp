import { useSyncExternalStore } from "react";

/** Claro, oscuro o lo que diga el sistema (D210). */
export type Theme = "light" | "dark" | "system";

/** La misma clave que lee `public/theme.js` al cargar. */
const PREFERENCE = "forge.theme";

/** El atributo de `<html>` es el estado: lo ponen `theme.js` al cargar y `setTheme` al elegir. */
const current = (): Theme => {
  const { theme } = document.documentElement.dataset;
  return theme === "light" || theme === "dark" ? theme : "system";
};
const subscribe = (onChange: () => void) => {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
};

export const useTheme = (): Theme => useSyncExternalStore(subscribe, current);

/** Se guarda en este navegador, como el menú plegado: cada pantalla tiene su luz. */
export const setTheme = (theme: Theme): void => {
  const { dataset } = document.documentElement;
  if (theme === "system") {
    window.localStorage.removeItem(PREFERENCE);
    delete dataset.theme;
  } else {
    window.localStorage.setItem(PREFERENCE, theme);
    dataset.theme = theme;
  }
};
