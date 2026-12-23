import { describe, expect, it } from "vitest";
import { defaultOs, installCommand } from "./install-command.ts";

describe("instalar Forge", () => {
  it("el comando lleva el origen de la página", () => {
    expect(installCommand("unix", "https://forge.example")).toBe(
      "curl -fsSL https://forge.example/install.sh | bash",
    );
    expect(installCommand("windows", "https://forge.example")).toBe(
      "irm https://forge.example/install.ps1 | iex",
    );
  });

  it("sale elegido el sistema del navegador", () => {
    expect(defaultOs("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("windows");
    expect(defaultOs("Mozilla/5.0 (X11; Linux x86_64)")).toBe("unix");
  });
});
