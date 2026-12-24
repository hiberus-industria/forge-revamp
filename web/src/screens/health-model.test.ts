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

const offline: HealthReport["devices"][number] = {
  id: "d-2",
  label: "portátil Windows",
  os: "windows",
  personName: "Pablo",
  lastSeenAt: "2026-12-15T08:00:00Z",
  problems: [{ kind: "offline", since: "2026-12-15T08:00:00Z" }],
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

  it("con varios dispositivos, el plazo es el del que menos diario tiene", () => {
    const silentFor = (...left: number[]): HealthReport["tools"][number] => ({
      ...missing,
      devices: left.length,
      affected: missing.affected.flatMap((d) =>
        left.map((diaryDaysLeft, i) => ({ ...d, deviceId: `d-${i}`, diaryDaysLeft })),
      ),
    });
    const lead = (t: HealthReport["tools"][number]) =>
      healthHeadline(report({ tools: [t] }), NOW).lead;
    expect(lead(silentFor(28, 1))).toBe("Lo guardado se borra en 1 día.");
    expect(lead(silentFor(28, 0))).toBe("Lo más antiguo guardado ya se ha borrado.");
    expect(toolRows([silentFor(28, 0)], NOW)[0]?.note).toMatch(
      /^Lo más antiguo guardado ya se ha borrado\. Se corrige/,
    );
  });

  it("la que va a otro sitio no es el titular", () => {
    expect(healthHeadline(report({ tools: [elsewhere] }), NOW).title).toBe("Todo llega.");
  });

  it("sin problemas, «Todo llega.»", () => {
    expect(healthHeadline(report(), NOW)).toEqual({
      title: "Todo llega.",
      lead: "Las herramientas no dan problemas, los dispositivos se conectan y los barridos van al día.",
    });
  });

  it("un trabajo fallido, antes que un dispositivo sin conexión", () => {
    const h = report({ devices: [offline] });
    expect(healthHeadline(h, NOW)).toEqual({
      title: "El portátil Windows de Pablo no se conecta desde el martes\u00a015.",
      lead: "Lo que Forge haya guardado en él llegará cuando vuelva.",
    });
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
    expect(healthHeadline(report({ devices: [clock, offline] }), NOW).title).toMatch(
      /^El portátil Windows de Pablo no se conecta/,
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
    const rows = toolRows(tools, NOW);
    expect(rows.map((r) => [r.name, r.state, r.note, r.problem])).toEqual([
      [
        "Claude Code 2.2.0",
        "Faltan llamadas desde el 16",
        "Forge guarda 28 días más lo que reconoció de las señales: al corregirlo se recupera lo que se pueda. Se corrige con una versión nueva de Forge. Después, pide una relectura.",
        true,
      ],
      [
        "Copilot CLI 1.0.9",
        "No llega telemetría desde el 16",
        "La telemetría de Copilot CLI la configura la empresa: ese uso no se cuenta.",
        false,
      ],
    ]);
    const [closed] = toolRows([{ ...elsewhere, reason: "port_closed" }], NOW);
    expect(closed).toMatchObject({
      note: "Se repara en él con:",
      command: "forge doctor --fix",
      problem: true,
    });
    // A quién le pasa y desde cuándo, en su detalle.
    expect(rows[0]?.facts?.[0]).toMatchObject({ value: "desde el 16" });
    // La que va a otro sitio se ve, pero no cuenta.
    expect(toolsTitle(tools)).toBe("1 herramienta por revisar");
    expect(toolsTitle([elsewhere, ok])).toBe("Herramientas");
    expect(upToDateLine(tools)).toBe("Al día: opencode 2.4.3.");
  });

  it("«Al día» no nombra la que falla en otro dispositivo, aunque sea la misma versión", () => {
    const ok: HealthReport["tools"][number] = {
      ...missing,
      state: "ok",
      reason: null,
      affected: [],
    };
    const opencode = { ...ok, toolKind: "opencode", version: "2.4.3" };
    expect(upToDateLine([missing, ok, opencode])).toBe("Al día: opencode 2.4.3.");
    expect(upToDateLine([missing, ok])).toBeNull();
    expect(upToDateLine([ok, opencode])).toBe("Todas al día: Claude Code 2.2.0 y opencode 2.4.3.");
    expect(upToDateLine([])).toBeNull();
  });

  it("el título cuenta herramientas, no filas: con dos versiones mal sigue siendo una", () => {
    expect(toolsTitle([missing, { ...missing, version: "2.1.9" }])).toBe(
      "1 herramienta por revisar",
    );
  });

  it("dos equipos con el mismo nombre y la misma persona son dos datos distintos", () => {
    const [row] = toolRows(
      [
        {
          ...missing,
          malformed: 12,
          affected: missing.affected.flatMap((d) => [
            { ...d, deviceId: "windows" },
            { ...d, deviceId: "wsl", since: "2026-11-30T08:00:00Z" },
          ]),
        },
      ],
      NOW,
    );
    expect(row?.state).toBe("Faltan llamadas desde el 30 de noviembre");
    expect(row?.facts).toEqual([
      { key: "windows", label: "portátil", sub: "Javier", value: "desde el 16" },
      { key: "wsl", label: "portátil", sub: "Javier", value: "desde el 30 de noviembre" },
      { key: "malformed", label: "Registros descartados", value: "12" },
    ]);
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
      facts: [
        { key: "d-3", label: "portátil", sub: "Pablo", value: "Forge antiguo, no la ejecuta" },
      ],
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
            { kind: "old_cli", cliVersion: "0.4.1" },
            { kind: "doctor", checks: ["vscode.settings", "forge.queue"] },
            {
              kind: "discarded",
              channels: [{ toolKind: "opencode", providerRaw: "openrouter", count: 214 }],
            },
          ],
        },
        offline,
      ],
      NOW,
    );
    expect(rows.map((r) => [r.state, r.problem, r.note, r.command])).toEqual([
      [
        "Forge 0.4.1, por debajo del mínimo",
        true,
        "No recibe relecturas. Se actualiza con:",
        "forge update",
      ],
      [
        "forge doctor falla",
        true,
        "Falla: vscode.settings, forge.queue. El detalle, con:",
        "forge doctor",
      ],
      ["214 usos descartados", false, "opencode con openrouter: no lo paga Hiberus.", undefined],
      [
        "Sin conexión desde el martes\u00a015",
        true,
        "Lo que Forge haya guardado en él llegará cuando vuelva. Si está encendido, que lo compruebe con:",
        "forge doctor",
      ],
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
