// El tema elegido en el menú de la persona (src/hooks/use-theme.ts), puesto antes del primer pintado
// y al día con las demás pestañas. Fichero aparte: la CSP no admite scripts en línea.
(() => {
  const apply = () => {
    const root = document.documentElement;
    const theme = window.localStorage.getItem("forge.theme");
    if (theme === "light" || theme === "dark") root.dataset.theme = theme;
    else delete root.dataset.theme;
  };
  apply();
  window.addEventListener("storage", apply);
})();
