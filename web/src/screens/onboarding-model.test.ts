import { describe, expect, it } from "vitest";
import {
  connectedText,
  defaultOs,
  firstPending,
  installCommand,
  monthDoneLead,
  monthState,
  monthStrip,
  monthSummary,
  type OnboardingSteps,
  reachable,
  reminder,
  type TimesheetDaySummary,
} from "./onboarding-model.ts";
import type { Device } from "./settings-model.ts";

const steps = (done: Partial<OnboardingSteps>): OnboardingSteps => ({
  intro: false,
  install: false,
  redmine: false,
  month: false,
  ...done,
});

const device = (
  label: string,
  backfill?: { since: string; doneAt: string | null } | null,
): Device => ({
  id: label,
  label,
  os: "linux",
  arch: "amd64",
  createdAt: "2026-12-15T08:00:00Z",
  connection: "online",
  status:
    backfill === undefined
      ? null
      : {
          at: "2026-12-15T09:00:00Z",
          cliVersion: "0.9.0",
          collectors: [],
          discardedChannels: [],
          backfill,
        },
});

const day = (d: string, uses: number, unresolved = 0, minutes = 60): TimesheetDaySummary => ({
  day: d,
  status: uses ? "open" : "empty",
  uses,
  unresolved,
  minutes,
  workHours: 8.5,
  export: "none",
});

describe("Primeros pasos", () => {
  it("se abre en el primer paso sin hacer; con todo hecho, en «Tu mes»", () => {
    expect(firstPending(steps({}))).toBe(1);
    expect(firstPending(steps({ intro: true }))).toBe(2);
    expect(firstPending(steps({ intro: true, install: true }))).toBe(3);
    expect(firstPending(steps({ intro: true, install: true, redmine: true, month: true }))).toBe(4);
  });

  it("sin instalar no se pasa de «Instala Forge»; Redmine no bloquea «Tu mes»", () => {
    expect(reachable(steps({}), 1)).toBe(1);
    expect(reachable(steps({ intro: true }), 1)).toBe(2);
    expect(reachable(steps({ intro: true, install: true }), 2)).toBe(4);
    expect(reachable(steps({}), 3)).toBe(3);
  });

  it("el comando lleva el origen de la página y el SO del navegador elige la pestaña", () => {
    expect(installCommand("unix", "https://forge.example")).toBe(
      "curl -fsSL https://forge.example/install.sh | bash",
    );
    expect(installCommand("windows", "https://forge.example")).toBe(
      "irm https://forge.example/install.ps1 | iex",
    );
    expect(defaultOs("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("windows");
    expect(defaultOs("Mozilla/5.0 (X11; Linux x86_64)")).toBe("unix");
  });

  it("nombra los dispositivos conectados", () => {
    expect(connectedText([])).toBe("Ningún dispositivo conectado todavía.");
    expect(connectedText([device("portátil", null)])).toBe("portátil conectado.");
    expect(connectedText([device("a", null), device("b", null), device("c", null)])).toBe(
      "a, b y c conectados.",
    );
  });

  it("la recuperación espera al heartbeat, sigue mientras un dispositivo la hace y no se inventa con un CLI antiguo", () => {
    expect(monthState(false, [device("sin señal")])).toBe("waiting");
    expect(monthState(false, [device("nuevo", { since: "2026-12-01", doneAt: null })])).toBe(
      "running",
    );
    expect(monthState(false, [device("antiguo", null)])).toBe("unknown");
    expect(monthState(true, [])).toBe("done");
  });

  it("resume el mes: días que se imputaron solos y días con algo sin tarea", () => {
    const summary = monthSummary([
      day("2026-12-01", 3),
      day("2026-12-02", 0),
      day("2026-12-03", 2, 1),
      day("2026-12-04", 5),
    ]);
    expect(summary).toEqual({ active: 3, resolved: 2, unresolved: 1, firstDay: "2026-12-01" });
    expect(monthDoneLead(summary)).toBe(
      "2 días se imputaron solos. En 1 día hay consumos sin tarea: te los pediremos en Horas.",
    );
    expect(monthDoneLead(monthSummary([day("2026-12-01", 1)]))).toBe("1 día se imputó solo.");
    expect(monthDoneLead(monthSummary([]))).toMatch(/^No hay uso de IA este mes/);
  });

  it("la tira tiene un día por columna: activos, vacíos y futuros", () => {
    const cells = monthStrip({ year: 2026, month: 12, day: 3 }, [
      day("2026-12-01", 2, 0, 120),
      day("2026-12-03", 1, 0, 30),
    ]);
    expect(cells).toHaveLength(31);
    expect(cells[0]).toMatchObject({ fill: "hatch", n: 1, height: 1, today: false });
    expect(cells[0]?.label).toBe("1 de diciembre: 2\u00a0h\u00a000");
    expect(cells[1]).toMatchObject({ fill: "none", n: 2, height: 0 });
    expect(cells[2]).toMatchObject({ fill: "hatch", n: 3, height: 0.25, today: true });
    expect(cells[3]).toMatchObject({ fill: "none", n: 4, today: false });
  });

  it("Tu trabajo recuerda cuántos pasos faltan y por qué importa el primero", () => {
    expect(reminder({ steps: steps({ redmine: true }), pending: 3, dismissed: true })).toEqual({
      message: "Te faltan 3 de los 4 primeros pasos.",
      why: "Sin Forge en ningún dispositivo, tu mes seguirá en blanco.",
    });
    expect(
      reminder({
        steps: steps({ intro: true, install: true, month: true }),
        pending: 1,
        dismissed: false,
      }),
    ).toEqual({
      message: "Te falta 1 de los 4 primeros pasos.",
      why: "Sin tu clave de Redmine, las horas que confirmes quedan pendientes de envío.",
    });
    expect(
      reminder({
        steps: steps({ intro: true, install: true, redmine: true, month: true }),
        pending: 0,
        dismissed: false,
      }),
    ).toBeNull();
  });
});
