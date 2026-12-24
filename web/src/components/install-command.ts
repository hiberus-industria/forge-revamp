export type InstallOs = "unix" | "windows";

/** Comando de instalación (08 § Instalación en un comando), con el origen de la página. */
export const installCommand = (os: InstallOs, origin: string): string =>
  os === "unix" ? `curl -fsSL ${origin}/install.sh | bash` : `irm ${origin}/install.ps1 | iex`;

/** El sistema del navegador decide el que sale elegido. */
export const defaultOs = (userAgent: string): InstallOs =>
  /Windows/i.test(userAgent) ? "windows" : "unix";
