// Datos de demostración para el entorno local (`make demo`): un equipo de 8 personas, 5 clientes y
// cuatro meses de trabajo, con la forma de los datos reales (títulos largos, prefijos de Redmine,
// nombres de equipo, ramas sin issue, modelos sin decidir, dispositivos que fallan). Con semilla
// fija: cambia algo según la hora, porque no hay usos en el futuro.
//
// BORRA los datos de la BD local, menos precios y migraciones, y solo acepta una BD en esta máquina.
// Con `--empty` solo borra (los e2e parten de una BD vacía). Los usos entran por SQL y los imputa y
// valora el worker.
//
// Con historia de varios meses (lo normal de cada tipo, cierres): `FORGE_LAUNCH_DATE=2026-09-01 make dev`.
import { createHash } from "node:crypto";
import pg from "pg";
import {
  API,
  api,
  event,
  madridDay,
  NON_MANAGER,
  type ToolStatus,
  token,
  toolStatus,
  USER,
} from "./seed.ts";

const url = process.env.FORGE_E2E_DATABASE_URL;
if (!url) throw new Error("Falta FORGE_E2E_DATABASE_URL (ver web/e2e/README.md)");
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) {
  throw new Error("La demo borra datos: solo se siembra en una BD de esta máquina.");
}

// ── Utilidades deterministas ────────────────────────────────────────────────────────────────────
let state = 0x5eed;
const random = (): number => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (min: number, max: number): number => min + random() * (max - min);
const int = (min: number, max: number): number => Math.floor(between(min, max + 1));
const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
const chance = (p: number): boolean => random() < p;
/** UUID fijo por nombre: repetir la siembra da los mismos enlaces. */
const uuid = (name: string): string => {
  const h = createHash("sha256").update(`forge-demo/${name}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-7${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const DAY_MS = 86_400_000;
const now = new Date();
const today = madridDay(now);
const addDays = (day: string, n: number): string =>
  new Date(Date.parse(`${day}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const weekday = (day: string): number => (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7;
const HOLIDAYS = new Set(["2026-10-12", "2026-11-02", "2026-12-07", "2026-12-08", "2026-12-25"]);
const working = (day: string): boolean => weekday(day) < 5 && !HOLIDAYS.has(day);
const workdaysFrom = (day: string, n: number): string => {
  let d = day;
  for (let left = n; left > 0 || !working(d); ) {
    d = addDays(d, 1);
    if (working(d)) left--;
  }
  return d;
};
const monday = addDays(today, -weekday(today));
const lastWorkday = (() => {
  let d = addDays(today, -1);
  while (!working(d)) d = addDays(d, -1);
  return d;
})();
/** Una hora de Madrid (cambio de hora incluido). */
const madrid = (day: string, minutes: number): Date => {
  const utc = new Date(`${day}T00:00:00Z`).getTime() + minutes * 60_000;
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Madrid",
      hour: "2-digit",
      hour12: false,
    }).format(new Date(`${day}T12:00:00Z`)),
  );
  return new Date(utc - (hour - 12) * 3_600_000);
};

// ── Equipo ──────────────────────────────────────────────────────────────────────────────────────
interface Person {
  key: string;
  id: string;
  name: string;
  redmine: number;
}
const marta = (await api("/v1/me", { token: await token(USER) })) as { id: string; name: string };
const ana = (await api("/v1/me", { token: await token(NON_MANAGER) })) as {
  id: string;
  name: string;
};
const person = (
  key: string,
  name: string,
  redmine: number,
  id = uuid(`person/${key}`),
): Person => ({
  key,
  id,
  name,
  redmine,
});
const PEOPLE = {
  marta: person("marta", marta.name, 101, marta.id),
  ana: person("ana", ana.name, 102, ana.id),
  javier: person("javier", "Javier Ortiz de Zárate", 103),
  lucia: person("lucia", "Lucía Fernández-Villaverde Martínez", 104),
  pablo: person("pablo", "Pablo Sanz", 105),
  inigo: person("inigo", "Íñigo Etxeberria", 106),
  diego: person("diego", "Diego Royo Lacasa", 107),
  nuria: person("nuria", "Nuria Lázaro", 108),
} as const;
type Who = keyof typeof PEOPLE;
const WHO = Object.keys(PEOPLE) as Who[];

// ── Clientes, proyectos de Redmine, tareas y repositorios ───────────────────────────────────────
const INTERNAL = "01938000-0000-7000-8000-000000000100";
const CLIENTS = [
  { id: INTERNAL, name: "Hiberus Industria 5.0", internal: true },
  { id: uuid("client/ferroluz"), name: "Ferroluz", internal: false },
  { id: uuid("client/monegros"), name: "Grupo Alimentario Monegros, S. Coop.", internal: false },
  { id: uuid("client/valdejalon"), name: "Cerámicas Valdejalón", internal: false },
  {
    id: uuid("client/aecs"),
    name: "Automoción del Ebro Componentes y Sistemas, S. A. U.",
    internal: false,
  },
  { id: uuid("client/moncayo"), name: "Textiles Moncayo", internal: false, archived: true },
];
const clientId = (name: string): string => {
  const found = CLIENTS.find((c) => c.name.startsWith(name));
  if (!found) throw new Error(name);
  return found.id;
};
interface Task {
  number: number;
  name: string;
  estimated?: number;
  closed?: boolean;
}
interface Project {
  key: string;
  client: string;
  name: string;
  redmine: number;
  repo: string | null;
  team: Who[];
  tasks: Task[];
}
const PROJECTS: Project[] = [
  {
    key: "osiris",
    client: "Hiberus",
    name: "Osiris",
    redmine: 388,
    repo: "osiris-platform",
    team: ["marta", "ana", "pablo", "lucia"],
    tasks: [
      {
        number: 48211,
        name: "Migrar la autenticación a OIDC con Keycloak y retirar las sesiones propias",
        estimated: 60,
      },
      { number: 48230, name: "Motor de reglas: versionado y simulación", estimated: 90 },
      {
        number: 48302,
        name: "Observabilidad (trazas, métricas y logs) en todos los servicios",
        estimated: 40,
      },
      { number: 47990, name: "Mantenimiento correctivo Osiris 2026" },
    ],
  },
  {
    key: "forge",
    client: "Hiberus",
    name: "Forge",
    redmine: 402,
    repo: "forge-revamp",
    team: ["marta", "javier"],
    tasks: [
      { number: 49020, name: "Diseño de la SPA", estimated: 80 },
      { number: 49031, name: "Recolectores del CLI", estimated: 120 },
    ],
  },
  {
    key: "gemelo",
    client: "Ferroluz",
    name: "FERRO-2026-014 Gemelo digital de planta (fase II)",
    redmine: 371,
    repo: "gemelo-planta-simulacion",
    team: ["marta", "inigo", "diego"],
    tasks: [
      {
        number: 47702,
        name: "Modelo de simulación de la línea de laminado en caliente",
        estimated: 160,
      },
      { number: 47715, name: "Visor 3D de planta en tiempo real", estimated: 110 },
      { number: 47733, name: "Ingesta OPC-UA", estimated: 70 },
      { number: 47799, name: "Reuniones y seguimiento" },
    ],
  },
  {
    key: "portal",
    client: "Ferroluz",
    name: "Portal de proveedores",
    redmine: 340,
    repo: "portal-proveedores",
    team: ["ana", "pablo"],
    tasks: [
      { number: 46120, name: "Evolutivos portal Q4", estimated: 100 },
      { number: 46155, name: "Homologación de proveedores y carga documental", estimated: 45 },
    ],
  },
  {
    key: "trazabilidad",
    client: "Grupo",
    name: "GAM-2026-031 Trazabilidad de lotes y etiquetado SSCC en almacenes de Fraga y Sariñena",
    redmine: 395,
    repo: "gam-trazabilidad-lotes-backend",
    team: ["ana", "lucia", "nuria"],
    tasks: [
      { number: 48801, name: "API de lotes, palés y movimientos", estimated: 130 },
      { number: 48817, name: "Impresión de etiquetas SSCC", estimated: 35 },
      { number: 48850, name: "Soporte en planta y puesta en marcha" },
    ],
  },
  {
    key: "hornos",
    client: "Cerámicas",
    name: "Optimización de hornos",
    redmine: 366,
    repo: "hornos-optimizer",
    team: ["inigo", "diego"],
    tasks: [
      { number: 47310, name: "Predicción de consumo de gas", estimated: 75 },
      { number: 47344, name: "Panel de operación", estimated: 50 },
    ],
  },
  {
    key: "mes",
    client: "Automoción",
    name: "AECS - MES línea 3: integración SAP PM / OPC-UA y paradas no planificadas",
    redmine: 399,
    repo: "aecs-mes-linea3-integration",
    team: ["javier", "lucia", "diego"],
    tasks: [
      {
        number: 48910,
        name: "Integración SAP PM (avisos y órdenes de mantenimiento)",
        estimated: 95,
      },
      {
        number: 48922,
        name: "Detección y clasificación de paradas no planificadas",
        estimated: 85,
      },
      { number: 48960, name: "Documentación y formación" },
    ],
  },
];
const REPO_ORG = "github.com/hiberus-industria";
const projectId = (key: string): string => uuid(`project/${key}`);
const taskId = (n: number): string => uuid(`task/${n}`);
const repoId = (name: string): string => uuid(`repo/${name}`);

// ── Issues ──────────────────────────────────────────────────────────────────────────────────────
type Type = "Feature" | "Bug" | "Task" | null;
const FEATURES = [
  "Login con OIDC y renovación silenciosa del token",
  "[Backend] Añadir endpoint `POST /v1/orders/{id}/confirm` con validación de stock y reintentos idempotentes",
  "Exportar órdenes a CSV",
  "feat(web): filtros persistentes en la URL para el listado de lotes",
  "Alertas por correo cuando una línea se para más de 5 minutos",
  "Histórico de cambios de cada regla con comparación lado a lado y posibilidad de volver a una versión anterior",
  "Subida de documentación por arrastre",
  "Simular una regla contra los datos de la última semana",
  "Mapa de calor de temperaturas",
  "Reintentos con backoff en el conector OPC-UA",
  "Roles por planta y turno",
  "Panel de turno: producción, paradas y OEE",
  "Etiquetas SSCC en ZPL para impresoras Zebra ZT411",
  "Notificaciones push",
  "Modo sin conexión para las PDA del almacén",
  "Clasificar paradas con el árbol de causas de SAP PM",
];
const BUGS = [
  "El token caduca y la sesión se queda en blanco",
  "fix(api): 500 al filtrar por fecha sin zona horaria",
  "Duplicados al reimportar movimientos",
  "Se pierde la última lectura del sensor cuando el gateway se reinicia en mitad de una ventana de agregación",
  "El gráfico de consumo no respeta el horario de verano",
  "Impresión de etiquetas cortada en formato A6",
  "Fuga de memoria en el visor 3D",
  "Contador de paradas desfasado en el cambio de turno",
];
const TASKS = [
  "Actualizar a Node 24 y pnpm 10",
  "Documentar el despliegue en planta",
  "chore(ci): cachear dependencias y paralelizar los tests de integración",
  "Revisar permisos del bucket de históricos",
  "Limpiar feature flags caducados",
];
interface Issue {
  id: string;
  number: number;
  title: string;
  type: Type;
  project: Project;
  task: Task;
  owner: Who;
  helper: Who | null;
  start: string;
  days: string[];
  delivered: boolean;
  heavy: boolean;
  labels: string[];
}
const numbers = new Map<string, number>();
const nextNumber = (repo: string): number => {
  const n = (numbers.get(repo) ?? int(90, 1400)) + int(1, 7);
  numbers.set(repo, n);
  return n;
};
const titles: Record<string, { list: string[]; at: number }> = {
  Feature: { list: FEATURES, at: 0 },
  Bug: { list: BUGS, at: 0 },
  Task: { list: TASKS, at: 0 },
};
const titleFor = (type: Type): string => {
  const t = titles[type ?? "Task"] as { list: string[]; at: number };
  return t.list[t.at++ % t.list.length] as string;
};
const branch = (i: Issue): string => {
  const slug = i.title
    .normalize("NFD")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .toLowerCase()
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return `${i.type === "Bug" ? "fix" : "feat"}/${i.number}-${slug}`;
};
const makeIssue = (
  type: Type,
  project: Project,
  owner: Who,
  start: string,
  length: number,
  delivered: boolean,
  heavy = false,
  title = titleFor(type),
): Issue => {
  const repo = project.repo as string;
  const number = nextNumber(repo);
  const days: string[] = [];
  for (let d = start, k = 0; days.length < length && k < 40; d = addDays(d, 1), k++) {
    if (d > today) break;
    if (working(d) && (days.length === 0 || chance(0.75))) days.push(d);
  }
  const others = project.team.filter((w) => w !== owner);
  return {
    id: uuid(`issue/${repo}#${number}`),
    number,
    title,
    type,
    project,
    task: pick(project.tasks),
    owner,
    helper: others.length > 0 && chance(0.22) ? pick(others) : null,
    start,
    days,
    delivered,
    heavy,
    labels: chance(0.5)
      ? [pick(["backend", "frontend", "infra", "bloqueante", "good first issue"])]
      : [],
  };
};
const withRepo = PROJECTS.filter((p) => p.repo);
const byKey = (key: string): Project => PROJECTS.find((p) => p.key === key) as Project;
const issues: Issue[] = [];
/** Historia: tres meses y medio de entregas, con más peso en Feature y Bug. */
const FIRST = "2026-09-01";
for (let d = FIRST; d < addDays(monday, -9); d = addDays(d, 1)) {
  if (!working(d) || !chance(0.94)) continue;
  const project = pick(withRepo);
  const r = random();
  const type: Type = r < 0.5 ? "Feature" : r < 0.82 ? "Bug" : r < 0.95 ? "Task" : null;
  const length = type === "Feature" ? int(2, 7) : type === "Bug" ? int(1, 3) : int(1, 2);
  issues.push(makeIssue(type, project, pick(project.team), d, length, true, chance(0.35)));
}
/** Las dos últimas semanas, elegidas: es lo que abre Tu trabajo de Marta y de Ana. */
const back = (n: number): string => {
  const d = addDays(today, -n);
  return working(d) ? d : workdaysFrom(d, 1);
};
issues.push(
  makeIssue(
    "Feature",
    byKey("osiris"),
    "marta",
    back(12),
    7,
    true,
    true,
    "Migrar la autenticación a OIDC y retirar las sesiones propias en todos los servicios de la plataforma",
  ),
  makeIssue(
    "Bug",
    byKey("forge"),
    "marta",
    back(4),
    2,
    true,
    false,
    "Tu trabajo no carga si el mes no tiene días laborables",
  ),
  makeIssue(
    "Feature",
    byKey("gemelo"),
    "marta",
    back(8),
    6,
    false,
    true,
    "Sincronizar el visor 3D con la simulación",
  ),
  makeIssue("Task", byKey("osiris"), "marta", back(1), 1, false, false),
  makeIssue(
    null,
    byKey("gemelo"),
    "marta",
    back(5),
    3,
    false,
    false,
    "Spike: formatos de malla para gemelos grandes",
  ),
  makeIssue(
    "Feature",
    byKey("forge"),
    "marta",
    back(1),
    2,
    false,
    true,
    "feat(web): pulir la interfaz con datos reales",
  ),
  makeIssue("Feature", byKey("portal"), "ana", back(11), 6, true, false),
  makeIssue("Bug", byKey("trazabilidad"), "ana", back(4), 3, true, true),
  makeIssue("Feature", byKey("trazabilidad"), "ana", back(6), 4, false, false),
  makeIssue("Feature", byKey("mes"), "javier", back(9), 6, true, true),
  makeIssue("Bug", byKey("mes"), "lucia", back(5), 2, true, false),
  makeIssue("Feature", byKey("hornos"), "inigo", back(10), 7, false, true),
  makeIssue("Bug", byKey("gemelo"), "diego", back(3), 2, false, false),
  makeIssue("Feature", byKey("osiris"), "pablo", back(7), 5, true, false),
);

// ── Dispositivos ────────────────────────────────────────────────────────────────────────────────
const ago = (hours: number): string => new Date(now.getTime() - hours * 3_600_000).toISOString();
type Tool = "claude_code" | "copilot_cli" | "copilot_vscode" | "opencode" | "codex";
const VERSIONS: Record<Tool, string> = {
  claude_code: "2.1.341",
  copilot_cli: "1.0.71",
  copilot_vscode: "1.128.0",
  opencode: "2.4.6",
  codex: "0.151.0",
};
/** Al día y con un uso hace una hora, si no se dice otra cosa. */
const status = (toolKind: Tool, over: Partial<ToolStatus> = {}): ToolStatus =>
  toolStatus(toolKind, VERSIONS[toolKind], { lastUseAt: ago(1), ...over });
interface Device {
  key: string;
  who: Who;
  label: string;
  os: "darwin" | "linux" | "windows" | "wsl";
  /** Las que tienen usos. */
  tools: Tool[];
  seenHoursAgo: number;
  cli?: string;
  /** Lo que dice su último heartbeat; si falta, sus herramientas al día. */
  status?: ToolStatus[];
  discarded?: { toolKind: string; providerRaw: string; count: number }[];
  rejected?: { toolKind: string; reason: string; count: number }[];
  checks?: { id: string; status: "warn" | "fail"; code: string }[];
}
const DEVICES: Device[] = [
  {
    key: "marta-wsl",
    who: "marta",
    label: "HIB-LT-04512 (Ubuntu en WSL)",
    os: "wsl",
    tools: ["claude_code", "opencode", "codex"],
    seenHoursAgo: 0.02,
    status: [
      status("claude_code"),
      status("codex", { lastUseAt: ago(3) }),
      status("copilot_cli", { lastUseAt: null }),
      status("opencode", {
        version: "2.5.0",
        state: "no_telemetry",
        reason: "config_missing",
        since: ago(30),
        lastUseAt: ago(31),
      }),
    ],
    discarded: [{ toolKind: "opencode", providerRaw: "openrouter", count: 14 }],
  },
  {
    key: "marta-win",
    who: "marta",
    label: "HIB-LT-04512",
    os: "windows",
    tools: ["copilot_vscode"],
    seenHoursAgo: 24 * 7,
  },
  {
    key: "ana-mac",
    who: "ana",
    label: "MacBook Pro de Ana",
    os: "darwin",
    tools: ["claude_code", "copilot_cli"],
    seenHoursAgo: 0.05,
    status: [
      status("claude_code"),
      status("copilot_cli", {
        state: "no_telemetry",
        reason: "sessions_without_signals",
        since: ago(20),
        lastUseAt: ago(26),
      }),
    ],
  },
  {
    key: "javier-win",
    who: "javier",
    label: "DESKTOP-7H3K2LQ",
    os: "windows",
    tools: ["claude_code", "copilot_vscode"],
    seenHoursAgo: 0.1,
    status: [
      status("claude_code", {
        version: "2.2.0",
        state: "missing_calls",
        reason: "no_tokens",
        since: ago(52),
        malformed: { missing_usage: 1840 },
        lastUseAt: ago(53),
      }),
      status("copilot_vscode", {
        state: "no_telemetry",
        reason: "other_destination",
        since: ago(24 * 9),
        lastUseAt: ago(24 * 9),
      }),
    ],
  },
  {
    key: "lucia-linux",
    who: "lucia",
    label: "lucia-fernandez-villaverde-thinkpad-x1",
    os: "linux",
    tools: ["claude_code", "opencode"],
    seenHoursAgo: 0.03,
    status: [
      status("claude_code", {
        version: "2.1.352",
        state: "missing_calls",
        reason: "sequence_gaps",
        since: ago(28),
      }),
      status("opencode"),
    ],
  },
  {
    key: "pablo-mac",
    who: "pablo",
    label: "MacBook Air de Pablo",
    os: "darwin",
    tools: ["copilot_cli", "copilot_vscode"],
    seenHoursAgo: 0.2,
    checks: [{ id: "forge.service", status: "fail", code: "service_not_installed" }],
    rejected: [
      { toolKind: "copilot_cli", reason: "clock", count: 2 },
      { toolKind: "copilot_vscode", reason: "invalid", count: 1 },
    ],
  },
  {
    key: "inigo-linux",
    who: "inigo",
    label: "HIB-WS-0088",
    os: "linux",
    tools: ["claude_code"],
    seenHoursAgo: 24 * 6,
  },
  {
    key: "diego-win",
    who: "diego",
    label: "HIB-LT-04377",
    os: "windows",
    tools: ["copilot_vscode", "claude_code"],
    seenHoursAgo: 0.3,
    // Un Forge anterior no dice cómo están sus herramientas.
    cli: "0.3.2",
    status: [],
  },
  {
    key: "nuria-mac",
    who: "nuria",
    label: "Mac mini de Nuria",
    os: "darwin",
    tools: ["claude_code", "codex"],
    seenHoursAgo: 1,
    status: [
      status("claude_code"),
      status("codex"),
      status("copilot_vscode", {
        state: "no_telemetry",
        reason: "managed",
        since: ago(24 * 5),
        lastUseAt: null,
      }),
    ],
  },
];
const deviceId = (key: string): string => uuid(`device/${key}`);

// ── Usos ────────────────────────────────────────────────────────────────────────────────────────
interface Model {
  tool: Tool;
  provider: string;
  raw: string;
  limit: number | null;
  cost: number;
}
const MODELS: Record<Tool, Model[]> = {
  claude_code: [
    { tool: "claude_code", provider: "anthropic", raw: "claude-opus-5-6", limit: null, cost: 1 },
    { tool: "claude_code", provider: "anthropic", raw: "claude-opus-5-6", limit: null, cost: 1 },
    {
      tool: "claude_code",
      provider: "anthropic",
      raw: "claude-sonnet-5-6",
      limit: null,
      cost: 0.5,
    },
    { tool: "claude_code", provider: "anthropic", raw: "claude-haiku-5-5", limit: null, cost: 0.1 },
  ],
  copilot_cli: [
    {
      tool: "copilot_cli",
      provider: "github-copilot",
      raw: "gpt-5.3-codex",
      limit: 272_000,
      cost: 0.5,
    },
    {
      tool: "copilot_cli",
      provider: "github-copilot",
      raw: "claude-sonnet-5.6",
      limit: 200_000,
      cost: 0.5,
    },
  ],
  copilot_vscode: [
    {
      tool: "copilot_vscode",
      provider: "github-copilot",
      raw: "gpt-5.6-sol",
      limit: 272_000,
      cost: 1,
    },
    {
      tool: "copilot_vscode",
      provider: "github-copilot",
      raw: "gemini-4-neon",
      limit: 200_000,
      cost: 0.7,
    },
  ],
  opencode: [
    { tool: "opencode", provider: "litellm", raw: "moonshotai/kimi-k3", limit: null, cost: 0.7 },
    { tool: "opencode", provider: "litellm", raw: "z-ai/glm-5.3", limit: null, cost: 0.4 },
  ],
  // En la terminal, con la cuenta de la persona (0 € para Hiberus); en VS Code, con Copilot (D213).
  codex: [
    { tool: "codex", provider: "openai", raw: "gpt-5.3-codex", limit: 272_000, cost: 0.5 },
    { tool: "codex", provider: "github-copilot", raw: "gpt-5.6-sol", limit: 272_000, cost: 1 },
  ],
};
/** Modelos que Forge no reconoce: salen en Catálogo y bloquean el cierre del mes en curso. */
const UNKNOWN: Model[] = [
  {
    tool: "copilot_vscode",
    provider: "github-copilot",
    raw: "gpt-5.3-codex-spark-preview",
    limit: 128_000,
    cost: 0.4,
  },
  {
    tool: "opencode",
    provider: "litellm",
    raw: "hiberus/industria-coder-32b-awq",
    limit: null,
    cost: 0.1,
  },
];
type Row = Record<string, unknown>;
const sessions: Row[] = [];
const events: Row[] = [];
let sessionCount = 0;
const occupied = new Map<string, number>();

const addSession = (input: {
  who: Who;
  day: string;
  repo: string | null;
  branch: string | null;
  path: string;
  heavy: boolean;
  calls: number;
  model?: Model;
}) => {
  const devices = DEVICES.filter((d) => d.who === input.who);
  const device = pick(devices);
  const tool = input.model ? input.model.tool : pick(device.tools);
  const model = input.model ?? pick(MODELS[tool]);
  const slot = `${input.who}/${input.day}`;
  const start = occupied.get(slot) ?? int(485, 560);
  const nowMinutes = (now.getTime() - madrid(input.day, 0).getTime()) / 60_000;
  const id = uuid(`session/${sessionCount}`);
  const externalId = uuid(`external/${sessionCount++}`);
  let minute = start;
  // Límite real del modelo, para que el contexto alto lo sea también con la ventana de models.dev.
  const window = model.limit ?? 200_000;
  let context = int(18_000, 32_000);
  const effort = input.heavy
    ? pick(["high", "high", "max"])
    : pick(["medium", "medium", "high", "low"]);
  let first: Date | null = null;
  let last: Date | null = null;
  let compact = false;
  for (let c = 0; c < input.calls; c++) {
    minute += c === 0 ? 0 : between(0.4, input.heavy ? 5 : 7);
    if (minute > nowMinutes - 3 || minute > 1150) break;
    const at = madrid(input.day, minute);
    first ??= at;
    last = at;
    // Codex no dice quién hizo cada llamada (12 § Equivalencias).
    const initiator =
      tool === "codex"
        ? null
        : compact
          ? "compaction"
          : c > 0 && chance(0.12)
            ? "subagent"
            : "agent";
    compact = false;
    const written = int(900, input.heavy ? 9_000 : 5_000);
    const output = int(200, input.heavy ? 3_800 : 2_200);
    const cached = initiator === "subagent" ? int(8_000, 26_000) : context;
    const usd = ((written * 5 + cached * 0.2 + output * 20) / 1_000_000) * model.cost;
    events.push({
      id: uuid(`event/${events.length}`),
      event_id: `sha256:${createHash("sha256").update(`demo/${events.length}`).digest("hex")}`,
      person_id: PEOPLE[input.who].id,
      device_id: deviceId(device.key),
      session_id: id,
      tool_kind: tool,
      tool_version: VERSIONS[tool],
      provider_raw: model.provider,
      model_raw: model.raw,
      occurred_at: at.toISOString(),
      period: input.day.slice(0, 7),
      tok_input: int(40, 900),
      tok_output: output,
      tok_cache_read: cached,
      tok_cache_write_5m: tool === "claude_code" ? 0 : written,
      tok_cache_write_1h: tool === "claude_code" ? written : 0,
      reported_credits: tool.startsWith("copilot") ? (usd / 0.01).toFixed(4) : null,
      ctx_repo: input.repo,
      ctx_branch: input.branch,
      ctx_path: input.path,
      ctx_path_kind: device.os === "windows" ? "windows" : device.os === "wsl" ? "wsl" : "posix",
      duration_ms: int(1_200, 48_000),
      initiator,
      effort: tool === "copilot_vscode" && chance(0.4) ? null : effort,
      context_limit: model.limit ?? 200_000,
    });
    context += written + output;
    if (input.heavy ? context > window * 0.93 : context > window * 0.6) {
      compact = true;
      context = int(24_000, 40_000);
    }
  }
  occupied.set(slot, minute + int(8, 55));
  if (!first || !last) return;
  sessions.push({
    id,
    device_id: deviceId(device.key),
    tool_kind: tool,
    external_id: externalId,
    parent_external_id: null,
    started_at: first.toISOString(),
    last_event_at: last.toISOString(),
  });
};

/** Lo que no llega por rama: queda «Sin tarea» hasta que se asigna. Solo desde la semana pasada. */
const LOOSE: { path: string; repo: string | null; branch: string | null }[] = [
  { path: "~/Descargas", repo: null, branch: null },
  { path: "~/dev/osiris-platform", repo: `${REPO_ORG}/osiris-platform`, branch: "main" },
  { path: "~/dev/spikes/mqtt-pruebas-de-carga-broker-emqx", repo: null, branch: null },
  {
    path: "~/dev/gemelo-planta-simulacion",
    repo: `${REPO_ORG}/gemelo-planta-simulacion`,
    branch: "develop",
  },
  {
    path: "C:\\Users\\jortiz\\Documents\\Informes técnicos\\AECS línea 3",
    repo: null,
    branch: null,
  },
];
for (const [who, day, k] of [
  ["marta", lastWorkday, 0],
  ["marta", lastWorkday, 1],
  ["marta", lastWorkday, 2],
  ["marta", today, 3],
  ["ana", lastWorkday, 0],
  ["javier", addDays(monday, -4), 4],
  ["javier", addDays(monday, -3), 4],
  ["pablo", addDays(monday, -5), 1],
] as const) {
  const loose = LOOSE[k] as (typeof LOOSE)[number];
  addSession({ who, day, ...loose, heavy: false, calls: int(4, 16) });
}
for (const issue of issues) {
  const repo = `${REPO_ORG}/${issue.project.repo}`;
  issue.days.forEach((day, k) => {
    const count = issue.heavy ? int(1, 3) : chance(0.3) ? 2 : 1;
    for (let s = 0; s < count; s++) {
      addSession({
        who: issue.helper && k > 0 && chance(0.4) ? issue.helper : issue.owner,
        day,
        repo,
        branch: branch(issue),
        path: `~/dev/${issue.project.repo}`,
        heavy: issue.heavy && chance(0.6),
        calls: issue.heavy ? int(30, 75) : int(8, 34),
      });
    }
  });
}
for (const [who, n, model] of [
  ["pablo", 3, UNKNOWN[0]],
  ["diego", 2, UNKNOWN[0]],
  ["lucia", 2, UNKNOWN[1]],
] as const) {
  const target = issues.filter(
    (i) => i.project.team.includes(who) && i.days.some((d) => d >= addDays(monday, -14)),
  )[0];
  if (!target) continue;
  for (let s = 0; s < n; s++) {
    addSession({
      who,
      day: pick(target.days),
      repo: `${REPO_ORG}/${target.project.repo}`,
      branch: branch(target),
      path: `~/dev/${target.project.repo}`,
      heavy: false,
      calls: int(6, 22),
      model: model as Model,
    });
  }
}

// ── Escritura ───────────────────────────────────────────────────────────────────────────────────
const db = new pg.Client({ connectionString: url });
await db.connect();
/** Inserta filas como JSON: los tipos los pone la tabla. */
const insert = async (table: string, rows: readonly Row[]) => {
  for (let i = 0; i < rows.length; i += 2_000) {
    const chunk = rows.slice(i, i + 2_000);
    const columns = Object.keys(chunk[0] as Row).join(", ");
    await db.query(
      `INSERT INTO ${table} (${columns})
       SELECT ${columns} FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb)`,
      [JSON.stringify(chunk)],
    );
  }
};

const emptyOnly = process.argv.includes("--empty");
if (!emptyOnly) {
  console.log(`Demo: ${issues.length} issues, ${sessions.length} sesiones, ${events.length} usos.`);
}
await db.query("BEGIN");
await db.query(`TRUNCATE attribution.active_contexts, attribution.attributions, attribution.confirmed_days,
  attribution.manual_assignments, valuation.valuations, valuation.pending_valuations,
  valuation.period_snapshots, valuation.period_snapshot_hours, timesheets.daily_timesheets,
  timesheets.timesheet_lines, timesheets.time_entry_exports, usage.usage_events, usage.sessions,
  periods.periods, reporting.pr_comments, identity.device_status, identity.resync_request_devices,
  identity.resync_requests, identity.credentials, identity.devices, shared.audit_log,
  catalog.branches, catalog.change_request_checks, catalog.change_request_reviews,
  catalog.change_request_work_items, catalog.change_requests, catalog.work_item_branches,
  catalog.work_item_events, catalog.work_items, catalog.charge_codes, catalog.external_projects,
  catalog.external_refs, catalog.project_members, catalog.project_time_entries, catalog.projects,
  catalog.repositories, catalog.webhook_deliveries, catalog.clients CASCADE`);
await db.query("DELETE FROM pricing.model_aliases");
await db.query("DELETE FROM identity.persons WHERE id <> ALL($1::uuid[])", [[marta.id, ana.id]]);
if (emptyOnly) {
  // El cliente interno lo pone una migración: los e2e cuentan con él.
  await insert(
    "catalog.clients",
    CLIENTS.filter((c) => c.internal).map(({ id, name, internal }) => ({
      id,
      name,
      aliases: [],
      internal,
    })),
  );
  await db.query("COMMIT");
  await db.end();
  console.log("BD local vacía, con marta y ana.");
  process.exit(0);
}
await insert(
  "identity.persons",
  WHO.filter((w) => w !== "marta" && w !== "ana").map((w) => ({
    id: PEOPLE[w].id,
    keycloak_sub: `demo-${w}`,
    email: `${w}@forge.test`,
    name: PEOPLE[w].name,
    redmine_user_id: PEOPLE[w].redmine,
    created_at: ago(24 * 100),
    onboarding_intro_at: ago(24 * 100),
  })),
);
for (const w of ["marta", "ana"] as const) {
  await db.query(
    `UPDATE identity.persons SET redmine_user_id = $2, onboarding_intro_at = now() - interval '100 days',
       onboarding_dismissed_at = NULL WHERE id = $1`,
    [PEOPLE[w].id, PEOPLE[w].redmine],
  );
}
// Un tipo de cambio publicado por día laborable (D141).
const rates: Row[] = [];
for (let d = addDays(FIRST, -4), r = 0.921; d <= today; d = addDays(d, 1)) {
  r += between(-0.0025, 0.0027);
  if (weekday(d) < 5) rates.push({ date: d, usd_eur: r.toFixed(6), source: "published" });
}
await db.query("DELETE FROM pricing.fx_rates");
await insert("pricing.fx_rates", rates);
await db.query(
  `UPDATE pricing.subscription_unit_prices SET valid_from = least(valid_from, $1::date)`,
  ["2026-06-01"],
);

await insert(
  "catalog.clients",
  CLIENTS.map((c) => ({
    id: c.id,
    name: c.name,
    aliases: [],
    internal: c.internal,
    archived_at: "archived" in c ? ago(24 * 40) : null,
  })),
);
await insert(
  "catalog.projects",
  PROJECTS.map((p) => ({
    id: projectId(p.key),
    client_id: clientId(p.client),
    name: p.name,
    aliases: [],
    archived_at: null,
  })),
);
const tasks = PROJECTS.flatMap((p) => p.tasks.map((t) => ({ p, t })));
await insert(
  "catalog.charge_codes",
  tasks.map(({ p, t }) => ({
    id: taskId(t.number),
    project_id: projectId(p.key),
    name: t.name,
    status: t.closed ? "closed" : "open",
    assignee_external_user: String(PEOPLE[p.team[0] as Who].redmine),
    estimated_hours: t.estimated ?? null,
    synced_at: now.toISOString(),
  })),
);
const ref = (
  entity: string,
  id: string,
  system: string,
  kind: string,
  external: string,
  meta: Row | null = null,
) => ({
  id: uuid(`ref/${system}/${kind}/${external}`),
  entity_type: entity,
  entity_id: id,
  system,
  kind,
  external_id: external,
  meta,
});
await insert("catalog.external_refs", [
  ...PROJECTS.map((p) => ref("project", projectId(p.key), "redmine", "project", String(p.redmine))),
  ...tasks.map(({ t }) =>
    ref("charge_code", taskId(t.number), "redmine", "issue", String(t.number)),
  ),
]);
await insert("catalog.external_projects", [
  ...PROJECTS.map((p) => ({
    system: "redmine",
    external_id: String(p.redmine),
    name: p.name,
    identifier: p.key,
    last_seen_at: now.toISOString(),
    dismissed_at: null,
    last_hours_on: lastWorkday,
    closed: false,
    has_children: false,
  })),
  ...[
    [412, "AECS - Mantenimiento predictivo de prensas (PoC) y cuadro de mando de vibraciones", 3],
    [415, "Osiris Ferroluz", 1],
    [417, "Formación y certificaciones I5.0", 6],
    [203, "Web corporativa 2024", null],
    [221, "Migración ERP Textiles Moncayo", null],
  ].map(([id, name, days]) => ({
    system: "redmine",
    external_id: String(id),
    name,
    identifier: `p${id}`,
    last_seen_at: now.toISOString(),
    dismissed_at: null,
    last_hours_on: days === null ? "2026-03-11" : addDays(today, -Number(days)),
    closed: false,
    has_children: false,
  })),
]);
await insert(
  "catalog.project_members",
  PROJECTS.flatMap((p) =>
    p.team.map((w) => ({
      project_id: projectId(p.key),
      external_user: String(PEOPLE[w].redmine),
      person_id: PEOPLE[w].id,
      synced_at: now.toISOString(),
    })),
  ),
);
await insert(
  "catalog.repositories",
  withRepo.map((p, i) => ({
    id: repoId(p.repo as string),
    github_id: 700_100 + i,
    canonical: `${REPO_ORG}/${p.repo}`,
    aliases: [],
    default_branch: "main",
    visibility: "private",
    issues_synced_at: ago(0.1),
    change_requests_synced_at: ago(0.1),
  })),
);
/** Cierre: el último día de trabajo de la issue, por la tarde (o hace un rato, si es hoy). */
const closing = (i: Issue): Date => {
  const last = i.days.at(-1) as string;
  const at = madrid(last, int(1_020, 1_110));
  return at > now ? new Date(now.getTime() - 25 * 60_000) : at;
};
const closed = new Map(issues.filter((i) => i.delivered).map((i) => [i.id, closing(i)]));
await insert("catalog.work_items", [
  ...issues.map((i) => ({
    id: i.id,
    repository_id: repoId(i.project.repo as string),
    number: i.number,
    title: i.title,
    state: i.delivered ? "closed" : "open",
    charge_code_id: taskId(i.task.number),
    charge_code_error: null,
    charge_code_ref: String(i.task.number),
    type: i.type,
    labels: i.labels,
    closed_at: closed.get(i.id)?.toISOString() ?? null,
    state_reason: i.delivered ? "completed" : null,
    updated_at: now.toISOString(),
  })),
  ...(
    [
      [
        "gam-trazabilidad-lotes-backend",
        "Conciliar inventario con el recuento manual",
        "closed",
        "48790",
      ],
      [
        "hornos-optimizer",
        "Calibrar termopares del horno 2 con las curvas del fabricante",
        "not_found",
        "473100",
      ],
    ] as const
  ).map(([repo, title, error, code]) => ({
    id: uuid(`issue/error/${repo}`),
    repository_id: repoId(repo),
    number: nextNumber(repo),
    title,
    state: "open",
    charge_code_id: null,
    charge_code_error: error,
    charge_code_ref: code,
    type: "Task",
    labels: [],
    closed_at: null,
    state_reason: null,
    updated_at: now.toISOString(),
  })),
]);
const requests = issues
  .filter((i) => i.delivered || i.days.length > 2)
  .map((i) => {
    const end = closed.get(i.id);
    const last = end ?? madrid(i.days.at(-1) as string, 900);
    const ready = new Date(
      last.getTime() - (i.delivered ? between(3, i.heavy ? 40 : 22) : 2) * 3_600_000,
    );
    return {
      i,
      id: uuid(`pr/${i.id}`),
      sha: createHash("sha1").update(i.id).digest("hex"),
      end,
      ready,
    };
  });
await insert(
  "catalog.change_requests",
  requests.map(({ i, id, sha, end, ready }) => ({
    id,
    repository_id: repoId(i.project.repo as string),
    number: nextNumber(i.project.repo as string),
    title: i.title,
    head_branch: branch(i),
    base_branch: "main",
    head_sha: sha,
    head_integration: false,
    state: end ? "merged" : "open",
    created_at: ready.toISOString(),
    ready_at: ready.toISOString(),
    merged_at: end?.toISOString() ?? null,
    closed_at: end?.toISOString() ?? null,
    additions: int(12, i.type === "Feature" ? 2_400 : 320),
    deletions: int(2, 700),
    changed_files: int(1, 48),
    commits: int(1, 19),
    updated_at: now.toISOString(),
  })),
);
await insert(
  "catalog.change_request_work_items",
  requests.map(({ i, id }) => ({ change_request_id: id, work_item_id: i.id })),
);
await insert(
  "catalog.change_request_reviews",
  requests.flatMap(({ i, id, end, ready }) => {
    if (!end) return [];
    const rounds = i.heavy ? int(1, 4) : int(1, 2);
    return Array.from({ length: rounds }, (_, r) => ({
      change_request_id: id,
      external_id: `${id}-${r}`,
      state: r === rounds - 1 ? "approved" : "changes_requested",
      by_bot: false,
      commit_sha: `${id}-${r}`,
      submitted_at: new Date(
        ready.getTime() + ((end.getTime() - ready.getTime()) * (r + 1)) / (rounds + 1),
      ).toISOString(),
    }));
  }),
);
await insert(
  "catalog.change_request_checks",
  requests.flatMap(({ id, sha, end, ready }) => {
    const at = new Date(ready.getTime() + 11 * 60_000);
    const failed = chance(0.14);
    return end
      ? [
          {
            change_request_id: id,
            head_sha: sha,
            kind: "check_suite",
            external_id: `${id}-ci`,
            name: "ci",
            conclusion: failed ? "failure" : "success",
            attempt: 1,
            completed_at: at.toISOString(),
          },
        ]
      : [];
  }),
);
await insert(
  "catalog.work_item_events",
  issues
    .filter((i) => i.delivered && chance(0.06))
    .map((i) => ({
      work_item_id: i.id,
      external_id: `reopen-${i.id}`,
      kind: "reopened",
      at: madrid(i.days.at(-1) as string, 600).toISOString(),
    })),
);
await insert(
  "catalog.branches",
  issues.map((i) => ({
    repository_id: repoId(i.project.repo as string),
    name: branch(i),
    created_at: madrid(i.days[0] as string, 480).toISOString(),
  })),
);
await insert("catalog.webhook_deliveries", [
  { delivery_id: "demo-1", event: "issues", received_at: ago(0.2) },
]);

await insert(
  "identity.devices",
  DEVICES.map((d) => ({
    id: deviceId(d.key),
    person_id: PEOPLE[d.who].id,
    label: d.label,
    os: d.os,
    arch: d.os === "darwin" ? "arm64" : "x64",
    machine_hash: createHash("sha256").update(d.key).digest("hex"),
    created_at: ago(24 * 95),
    revoked_at: null,
  })),
);
await insert(
  "identity.device_status",
  DEVICES.map((d) => ({
    device_id: deviceId(d.key),
    at: ago(d.seenHoursAgo),
    cli_version: d.cli ?? "0.7.0",
    tools: d.status ?? d.tools.map((t) => status(t, { lastUseAt: ago(d.seenHoursAgo + 1) })),
    discarded_channels: d.discarded ?? [],
    rejected: d.rejected ?? [],
    doctor: {
      checkedAt: ago(d.seenHoursAgo),
      source: "daemon",
      cliVersion: d.cli ?? "0.7.0",
      checks: d.checks ?? [],
    },
  })),
);
const resync = uuid("resync/1");
await insert("identity.resync_requests", [
  {
    id: resync,
    tool_kind: "claude_code",
    tool_version: null,
    since: addDays(monday, -14),
    min_cli_version: "0.5.0",
    reason: "Las compactaciones de Claude Code 2.1.340 no contaban su coste.",
    requested_by: marta.id,
    requested_at: ago(70),
  },
]);
await insert(
  "identity.resync_request_devices",
  DEVICES.filter((d) => d.tools.includes("claude_code")).map((d, i) => ({
    request_id: resync,
    device_id: deviceId(d.key),
    delivered_at: i < 4 ? ago(60) : null,
    done_at: i < 4 ? ago(59) : null,
  })),
);
await insert("identity.credentials", [
  {
    person_id: marta.id,
    system: "redmine",
    secret_ciphertext: "\\x00",
    key_version: "dev",
    external_login: "mmanager",
    last4: "9f3c",
    invalid_at: null,
    updated_at: ago(24 * 60),
  },
]);

/** Horas en Redmine: cada día laborable, repartido entre los proyectos de la persona. */
const entries: Row[] = [];
for (const w of WHO) {
  const own = PROJECTS.filter((p) => p.team.includes(w));
  for (let d = FIRST; d < today; d = addDays(d, 1)) {
    if (!working(d) || chance(0.06)) continue;
    let left = weekday(d) === 4 ? 7 : 8.5;
    while (left > 0) {
      const hours = Math.min(left, int(4, 20) / 4);
      left -= hours;
      const p = pick(own);
      entries.push({
        external_id: `demo-${entries.length}`,
        project_id: projectId(p.key),
        charge_code_id: taskId(pick(p.tasks).number),
        person_id: PEOPLE[w].id,
        external_user: String(PEOPLE[w].redmine),
        day: d,
        hours,
        synced_at: now.toISOString(),
        deleted_at: null,
      });
    }
  }
}
await insert("catalog.project_time_entries", entries);

const used = new Set(events.map((e) => e.session_id));
await insert(
  "usage.sessions",
  sessions.filter((s) => used.has(s.id as string)),
);
await insert(
  "usage.usage_events",
  events.map((e) => ({
    ...e,
    tok_reasoning: 0,
    reported_cost_usd: null,
    speed: "standard",
    parser_rev: 1,
    estimated: false,
    ingested_at: now.toISOString(),
  })),
);
await db.query("COMMIT");

// ── El worker imputa y valora ───────────────────────────────────────────────────────────────────
const count = async (sql: string): Promise<number> => Number((await db.query(sql)).rows[0].n);
const wait = async (what: string, done: () => Promise<boolean>, seconds = 420) => {
  process.stdout.write(`Esperando: ${what}`);
  for (let i = 0; i < seconds / 2; i++) {
    if (await done()) return console.log(" · hecho");
    process.stdout.write(".");
    await new Promise((r) => setTimeout(r, 2_000));
  }
  throw new Error(`No termina: ${what}`);
};
// Un uso por la API de ingesta despierta los dos barridos sin esperar al cron de 5 min.
await api("/v1/ingest/events", {
  token: await token(USER),
  method: "POST",
  body: JSON.stringify({
    events: [
      {
        ...event(deviceId("marta-wsl"), new Date(now.getTime() - 60_000), "main"),
        context: { repo: null, branch: null, path: "~/Descargas", pathKind: "posix" },
      },
    ],
  }),
});
const total = events.length + 1;
await wait("imputación y valoración", async () => {
  const a = await count("SELECT count(*)::int AS n FROM attribution.attributions");
  const v = await count(
    "SELECT (SELECT count(*) FROM valuation.valuations) + (SELECT count(*) FROM valuation.pending_valuations) AS n",
  );
  return a >= total && v >= total;
});
await wait(
  "horas de cada día",
  async () =>
    (await count(`SELECT (
      (SELECT count(*) FROM timesheets.daily_timesheets) >=
        (SELECT count(DISTINCT (person_id, (occurred_at AT TIME ZONE 'Europe/Madrid')::date)) FROM usage.usage_events)
      AND (SELECT sum(uses) FROM timesheets.daily_timesheets) = (SELECT count(*) FROM usage.usage_events)
      AND (SELECT sum(unresolved) FROM timesheets.daily_timesheets) =
        (SELECT count(*) FROM attribution.attributions WHERE status = 'unresolved')
    )::int AS n`)) === 1,
);

// ── Días confirmados: todos menos los últimos y los que tienen usos sin tarea ───────────────────
await db.query("BEGIN");
const confirmed = `SELECT person_id, day FROM timesheets.daily_timesheets
  WHERE unresolved = 0 AND day < $1::date
    AND NOT (day >= $1::date - 7 AND person_id = ANY($2::uuid[]))
    AND NOT (person_id = $3 AND day IN (SELECT max(day) FROM timesheets.daily_timesheets WHERE person_id = $3 AND day < $1::date))`;
const params = [today, [PEOPLE.javier.id, PEOPLE.inigo.id], marta.id];
const { rows: days } = await db.query<{ person_id: string; day: Date }>(confirmed, params);
await db.query(
  `INSERT INTO attribution.confirmed_days (person_id, day, confirmed_at)
   SELECT person_id, day, (day + 1)::timestamptz - interval '6 hours' FROM (${confirmed}) d`,
  params,
);
await db.query(`UPDATE timesheets.daily_timesheets t SET status = 'confirmed', confirmed_at = c.confirmed_at
  FROM attribution.confirmed_days c WHERE c.person_id = t.person_id AND c.day = t.day`);
await db.query(`UPDATE attribution.attributions a SET frozen_at = c.confirmed_at
  FROM usage.usage_events e, attribution.confirmed_days c
  WHERE e.id = a.usage_event_id AND c.person_id = e.person_id
    AND c.day = (e.occurred_at AT TIME ZONE 'Europe/Madrid')::date`);
await db.query(`INSERT INTO timesheets.time_entry_exports
    (id, person_id, day, charge_code_id, hours, external_id, comments, status, attempted_at, sent_at, updated_at)
  SELECT gen_random_uuid(), l.person_id, l.day, l.charge_code_id, round(coalesce(l.minutes_final, l.minutes_suggested) / 60.0, 2),
    'forge-' || row_number() OVER (), '[Forge]', 'sent', c.confirmed_at, c.confirmed_at, c.confirmed_at
  FROM timesheets.timesheet_lines l JOIN attribution.confirmed_days c ON c.person_id = l.person_id AND c.day = l.day`);
// Un envío que Redmine rechazó: sale en su día de Horas y en el contador.
await db.query(
  `UPDATE timesheets.time_entry_exports SET status = 'failed', error_kind = 'rejected', sent_at = NULL,
    external_id = NULL, error = 'La petición no puede ser aceptada: la tarea está cerrada para imputaciones'
  WHERE id = (SELECT id FROM timesheets.time_entry_exports WHERE person_id = $1 ORDER BY day DESC LIMIT 1)`,
  [marta.id],
);
// Y otro día con Redmine caído: Forge lo repite solo, así que ni va en rojo ni cuenta.
await db.query(
  `UPDATE timesheets.time_entry_exports SET status = 'failed', error_kind = 'transient', sent_at = NULL,
    external_id = NULL, error = 'Redmine responde 503'
  WHERE id = (SELECT id FROM timesheets.time_entry_exports WHERE person_id = $1
    AND day < (SELECT max(day) FROM timesheets.time_entry_exports WHERE person_id = $1)
    ORDER BY day DESC LIMIT 1)`,
  [marta.id],
);
await db.query("COMMIT");
console.log(`${days.length} días confirmados.`);

for (const view of [
  "mv_call_stats",
  "mv_session_stats",
  "mv_work_units",
  "mv_daily_person_project",
]) {
  await db.query(`REFRESH MATERIALIZED VIEW reporting.${view}`);
}

// ── Meses cerrados: los anteriores al último, por la API (solo si el lanzamiento lo permite) ────
const manager = await token(USER);
const months = [...new Set(events.map((e) => e.period as string))].sort().slice(0, -2);
for (const period of months) {
  const res = await fetch(`${API}/v1/periods/${period}/close`, {
    method: "POST",
    headers: { authorization: `Bearer ${manager}`, "content-type": "application/json" },
    body: "{}",
  });
  console.log(
    `Cierre de ${period}: ${res.status}${res.ok ? "" : ` ${(await res.text()).slice(0, 200)}`}`,
  );
}
await db.end();
console.log(
  `Listo: http://localhost:5173 como ${USER.username} o ${NON_MANAGER.username} (contraseña ${USER.password}).`,
);
