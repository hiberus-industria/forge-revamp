import { useEffect } from "react";

/**
 * Mientras un panel o un diálogo está montado, la app de detrás no recibe foco ni la lee un lector de
 * pantalla. Lo hace `inert` y no el modo modal de Radix, que inyecta estilos que la CSP no admite.
 */
export const useInertApp = (): void => {
  useEffect(() => {
    const app = document.getElementById("root");
    if (!app) return;
    app.inert = true;
    return () => {
      app.inert = false;
    };
  }, []);
};
