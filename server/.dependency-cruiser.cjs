// Reglas de dependencia del monolito modular (02-architecture § Reglas de dependencia).
// Las rutas no van ancladas a `^src/` para que el test con fixtures use las mismas reglas.
const SRC = "(^|/)src/";

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "domain-pure",
      comment:
        "Regla 1: domain solo importa su propio domain y shared/kernel (sin I/O ni librerías).",
      severity: "error",
      from: { path: `${SRC}modules/([^/]+)/domain/` },
      to: {
        pathNot: [`${SRC}modules/$2/domain/`, `${SRC}shared/kernel/`],
      },
    },
    {
      name: "kernel-pure",
      comment: "shared/kernel es la base de todo: no conoce módulos, integraciones ni main.",
      severity: "error",
      from: { path: `${SRC}shared/kernel/` },
      to: { path: `${SRC}(modules|integrations|main)/` },
    },
    {
      name: "shared-no-modules",
      comment: "shared (kernel, audit, sweeps, db, http) no depende de ningún módulo.",
      severity: "error",
      from: { path: `${SRC}shared/` },
      to: { path: `${SRC}(modules|integrations|main)/` },
    },
    {
      name: "module-public-api-only",
      comment: "Regla 2: desde fuera de un módulo solo se importa su index.ts (main/ incluido).",
      severity: "error",
      from: { path: `${SRC}(modules/([^/]+)/|integrations/|main/)` },
      to: {
        path: `${SRC}modules/([^/]+)/.+`,
        pathNot: [`${SRC}modules/$3/`, `${SRC}modules/[^/]+/index\\.ts$`],
      },
    },
    {
      name: "core-no-adapters",
      comment: "Regla 3: domain y application no importan adaptadores ni integraciones.",
      severity: "error",
      from: { path: `${SRC}modules/[^/]+/(domain|application)/` },
      to: { path: `${SRC}(integrations/|modules/[^/]+/adapters/)` },
    },
    {
      name: "only-main-composes",
      comment: "Regla 4: main/ es el único que conoce todo; nadie lo importa.",
      severity: "error",
      from: { pathNot: `${SRC}main/` },
      to: { path: `${SRC}main/` },
    },
    {
      name: "src-no-dev-deps",
      comment:
        "La imagen instala solo las dependencias de producción: lo que src/ importa en ejecución no puede ser una devDependency (server-v0.8.0 no arrancaba por `yaml`).",
      severity: "error",
      from: { path: SRC },
      to: { dependencyTypes: ["npm-dev"], dependencyTypesNot: ["type-only"] },
    },
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsConfig: { fileName: "tsconfig.json" },
    tsPreCompilationDeps: true,
    // typescript@7.0 no expone la API que usa dependency-cruiser: se analiza con swc.
    parser: "swc",
    enhancedResolveOptions: { extensions: [".ts", ".js"] },
  },
};
