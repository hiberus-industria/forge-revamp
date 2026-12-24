import { describe, expect, it } from "vitest";
import {
  deviceRows,
  type HealthReport,
  healthHeadline,
  resyncRow,
  serverRows,
  toolRows,
  toolsTitle,
  upToDateLine,
} from "./health-model.ts";

const NOW = new Date("2026-12-18T10:00:00Z");

const report = (over: Partial<HealthReport> = {}): HealthReport => ({
  generatedAt: NOW.toISOString(),
  counter: 0,
  tools: [],
  resyncs: [],
  rereadableTools: ["claude_code", "copilot_cli", "opencode"],
  minCliVersion: "0.3.0",
  devices: [],
  chargeCodeIssues: [],
  server: {
    sweeps: [
      {
        job: "valuation.value",
        lastStartedAt: "2026-12-18T09:57:00Z",
        lastFinishedAt: "2026-12-18T09:57:00Z",
        lastSucceededAt: "2026-12-18T09:57:00Z",
        processed: 3,
        error: null,
        late: false,
        lateAfterMinutes: 15,
      },
    ],
    failedJobs: [],
    valuation: { byReason: {}, undecidedModels: 0, unknown: 0 },
    attribution: { unknown: 0 },
    missingPriceProviders: [],
    lastWebhookAt: null,
    missingCalendarYear: null,
  },
  ...over,
});

const missing: HealthReport["tools"][number] = {
  toolKind: "claude_code",
  version: "2.2.0",
  state: "missing_calls",
  reason: "no_tokens",
  devices: 1,
  malformed: 0,
  affected: [
    {
      deviceId: "d-1",
      deviceLabel: "portátil",
      personName: "Javier",
      since: "2026-12-16T08:00:00Z",
      diaryDaysLeft: 28,
    },
  ],
};
const elsewhere: HealthReport["tools"][number] = {
  ...missing,
  toolKind: "copilot_cli",
  version: "1.0.9",
  state: "no_telemetry",
  reason: "managed",
  affected: missing.affected.map((d) => ({ ...d, diaryDaysLeft: null })),
};

describe("Salud: titular (11 § 7)", () => {
  it("abre con la primera herramienta que cuenta, con lo que queda de diario", () => {
    expect(healthHeadline(report({ tools: [elsewhere, missing] }), NOW)).toEqual({
      title: "Faltan llamadas de Claude Code en el portátil de Javier desde el miércoles\u00a016.",
      lead: "Lo guardado se borra en 28 días.",
    });
    const silent: HealthReport["tools"][number] = {
      ...elsewhere,
      reason: "port_closed",
      devices: 2,
      affected: ["2026-12-16T08:00:00Z", "2026-12-14T08:00:00Z"].map((since, i) => ({
        deviceId: `d-${i}`,
        deviceLabel: "portátil",
        personName: "Javier",
        since,
        diaryDaysLeft: null,
      })),
    };
    expect(healthHeadline(report({ tools: [silent, missing] }), NOW)).toEqual({
      title: "No llega la telemetría de Copilot CLI en 2 dispositivos desde el lunes\u00a014.",
      lead: "",
    });
  });

  it("la que va a otro sitio no es el titular", () => {
    expect(healthHeadline(report({ tools: [elsewhere] }), NOW).title).toBe("Todo llega.");
  });

  it("sin problemas, «Todo llega.»", () => {
    expect(healthHeadline(report(), NOW).title).toBe("Todo llega.");
  });

  it("un trabajo fallido, antes que un dispositivo sin conexión", () => {
    const h = report({
      devices: [
        {
          id: "d-2",
          label: "portátil Windows",
          os: "windows",
          personName: "Pablo",
          lastSeenAt: "2026-12-15T08:00:00Z",
          problems: [{ kind: "offline", since: "2026-12-15T08:00:00Z" }],
        },
      ],
    });
    expect(healthHeadline(h, NOW).title).toBe(
      "El portátil Windows de Pablo no se conecta desde el martes\u00a015.",
    );
    h.server.failedJobs = [
      { queue: "pricing.snapshot", failedAt: "2026-12-18T09:20:00Z", error: "models.dev: 503" },
    ];
    expect(healthHeadline(h, NOW).title).toBe("Precios y tipo de cambio ha fallado.");
  });
});

describe("Salud: usos rechazados (D218)", () => {
  const device = (
    usages: { toolKind: string; reason: string; count: number }[],
  ): HealthReport["devices"][number] => ({
    id: "d-5",
    label: "portátil",
    os: "windows",
    personName: "Pablo",
    lastSeenAt: NOW.toISOString(),
    problems: [{ kind: "rejected", usages }],
  });
  const clock = device([{ toolKind: "claude_code", reason: "clock", count: 2 }]);

  it("«2 usos rechazados», en rojo, con su herramienta y su motivo", () => {
    expect(deviceRows([clock], NOW)).toEqual([
      expect.objectContaining({
        state: "2 usos rechazados",
        problem: true,
        note: "2 de Claude Code: la hora del equipo va adelantada.",
      }),
    ]);
  });

  it("una frase por herramienta y motivo, también con un solo uso y con el lote entero", () => {
    const [row] = deviceRows(
      [
        device([
          { toolKind: "opencode", reason: "http_413", count: 1200 },
          { toolKind: "claude_code", reason: "conflict", count: 3 },
          { toolKind: "claude_code", reason: "invalid", count: 1 },
          { toolKind: "opencode", reason: "motivo_nuevo", count: 1 },
        ]),
      ],
      NOW,
    );
    expect(row?.state).toBe("1.205 usos rechazados");
    expect(row?.note).toBe(
      "1.200 de opencode: el servidor no admitió el envío (413). " +
        "3 de Claude Code: ya constan a nombre de otra persona. " +
        "1 de Claude Code: no tiene la forma que Forge espera. " +
        "1 de opencode: motivo_nuevo.",
    );
    expect(
      deviceRows([device([{ toolKind: "opencode", reason: "invalid", count: 1 }])], NOW)[0]?.state,
    ).toBe("1 uso rechazado");
  });

  it("es el titular si no hay nada más urgente", () => {
    expect(healthHeadline(report({ devices: [clock] }), NOW)).toEqual({
      title: "Forge no admitió 2 usos del portátil de Pablo.",
      lead: "2 de Claude Code: la hora del equipo va adelantada.",
    });
    const offline: HealthReport["devices"][number] = {
      ...clock,
      id: "d-6",
      label: "sobremesa",
      problems: [{ kind: "offline", since: "2026-12-14T08:00:00Z" }],
    };
    expect(healthHeadline(report({ devices: [clock, offline] }), NOW).title).toMatch(
      /^El sobremesa de Pablo no se conecta/,
    );
  });
});

describe("Salud: hojas", () => {
  it("herramientas: las que cuentan en rojo, las de otro sitio en grafito y las demás en una línea", () => {
    const ok: HealthReport["tools"][number] = {
      ...missing,
      toolKind: "opencode",
      version: "2.4.3",
      state: "ok",
      reason: null,
      affected: [],
    };
    const tools = [missing, elsewhere, ok];
    const rows = toolRows(tools);
    expect(rows.map((r) => [r.name, r.state, r.note, r.problem])).toEqual([
      [
        "Claude Code 2.2.0",
        "Faltan llamadas desde el 16",
        "Lo guardado se borra en 28 días.",
        true,
      ],
      ["Copilot CLI 1.0.9", "No llega telemetría desde el 16", "", false],
    ]);
    // A quién le pasa y desde cuándo, en su detalle.
    expect(rows[0]?.facts?.[0]).toMatchObject({ value: "desde el 16" });
    expect(toolsTitle(tools)).toBe("2 herramientas por revisar");
    expect(upToDateLine(tools)).toBe("Al día: opencode 2.4.3.");
  });

  it("relecturas: «5 de 6» y quién falta, con Forge antiguo", () => {
    const row = resyncRow(
      {
        id: "r-1",
        toolKind: "claude_code",
        toolVersion: null,
        since: "2026-11-20",
        minCliVersion: "0.3.0",
        reason: "subagentes contados dos veces",
        requestedBy: "Diego",
        requestedAt: "2026-12-18T09:00:00Z",
        done: 5,
        total: 6,
        missing: [
          {
            deviceId: "d-3",
            deviceLabel: "portátil",
            personName: "Pablo",
            state: "old_cli",
            deliveredAt: null,
          },
        ],
      },
      NOW,
    );
    expect(row).toMatchObject({
      name: "Claude Code, desde el 20 nov",
      state: "5 de 6",
      note: "subagentes contados dos veces. La pidió Diego hace 1 h.",
      facts: [{ label: "portátil", sub: "Pablo", value: "Forge antiguo, no la ejecuta" }],
    });
  });

  it("dispositivos: una fila por problema", () => {
    const rows = deviceRows(
      [
        {
          id: "d-4",
          label: "Portátil Linux",
          os: "linux",
          personName: "Elena",
          lastSeenAt: NOW.toISOString(),
          problems: [
            { kind: "doctor", checks: ["vscode.settings"] },
            {
              kind: "discarded",
              channels: [{ toolKind: "opencode", providerRaw: "openrouter", count: 214 }],
            },
          ],
        },
      ],
      NOW,
    );
    expect(rows.map((r) => [r.state, r.problem, r.command])).toEqual([
      ["VS Code sin configurar", true, "forge doctor --fix"],
      ["214 usos descartados", false, undefined],
    ]);
  });

  it("servidor: modelos sin decidir enlazan a Catálogo; atrasada y trabajos fallidos en rojo", () => {
    const h = report();
    h.server.valuation = { byReason: { model_pending: 50 }, undecidedModels: 2, unknown: 0 };
    const [valuation] = serverRows(h.server, NOW);
    expect(valuation).toMatchObject({
      name: "Valoración",
      meta: "Hace 3 min",
      state: "50 usos pendientes",
      tone: "quiet",
      note: "Faltan 2 modelos en Catálogo.",
      link: { to: "/catalog" },
    });
    h.server.sweeps = [{ ...(h.server.sweeps[0] as (typeof h.server.sweeps)[number]), late: true }];
    h.server.failedJobs = [
      {
        queue: "timesheets.export",
        failedAt: "2026-12-18T09:20:00Z",
        error: "Redmine no responde (503)",
      },
    ];
    const rows = serverRows(h.server, NOW);
    expect(rows[0]).toMatchObject({ state: "Atrasada", tone: "bad" });
    expect(rows[1]).toMatchObject({
      name: "Envío de horas a Redmine",
      state: "Redmine no responde (503)",
      tone: "bad",
    });
  });

  it("servidor: lo que aún no ha llegado o terminado nunca no va como correcto", () => {
    const tones = (h: HealthReport) => serverRows(h.server, NOW).map((r) => [r.meta, r.tone]);
    const h = report();
    expect(tones(h)).toEqual([
      ["Hace 3 min", "good"],
      ["Ninguno recibido", "quiet"],
    ]);
    const sweep = h.server.sweeps[0] as (typeof h.server.sweeps)[number];
    h.server.lastWebhookAt = "2026-12-18T09:00:00Z";
    for (const job of ["valuation.value", "pricing.snapshot"]) {
      const never = { ...sweep, job, lastSucceededAt: null };
      h.server.sweeps = [never];
      expect(tones(h)).toEqual([
        ["Aún no ha terminado bien", "quiet"],
        ["Último hace 1 h", "good"],
      ]);
      // Con retraso, sí es un problema.
      h.server.sweeps = [{ ...never, late: true }];
      expect(tones(h)[0]).toEqual(["Aún no ha terminado bien", "bad"]);
    }
  });
});
