// Genera los tipos Zod del contrato a partir de contracts/usage-event.v1.schema.json.
// No editar el fichero generado a mano: `make gen` (o `pnpm --filter @forge/server gen`).
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { jsonSchemaToZod } from "json-schema-to-zod";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const schemaPath = resolve(root, "contracts/usage-event.v1.schema.json");
const outPath = resolve(root, "server/src/shared/contracts/usage-event.v1.gen.ts");

const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
const code = jsonSchemaToZod(schema, {
  name: "usageEventV1Schema",
  module: "esm",
  type: "UsageEventV1",
  withoutDescribes: true,
});

const header = [
  "// GENERADO por server/scripts/gen-contracts.mjs desde contracts/usage-event.v1.schema.json.",
  "// No editar a mano. z.object descarta los campos desconocidos (strip, D112).",
  "",
].join("\n");

writeFileSync(outPath, `${header}${code}\n`);
execFileSync("pnpm", ["exec", "biome", "format", "--write", outPath], { stdio: "inherit" });
console.log(`gen: ${outPath}`);
