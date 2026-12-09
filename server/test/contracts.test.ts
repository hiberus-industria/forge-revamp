// Equivalencia entre el JSON Schema del contrato (fuente de verdad) y el Zod generado,
// sobre los ejemplos de contracts/examples (válidos e inválidos).
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { describe, expect, it } from "vitest";
import { usageEventV1Schema } from "../src/shared/contracts/usage-event.v1.gen.ts";

const contracts = resolve(import.meta.dirname, "../../contracts");
const schema: unknown = JSON.parse(
  readFileSync(resolve(contracts, "usage-event.v1.schema.json"), "utf8"),
);

// ajv-formats se publica como CommonJS: el default puede venir envuelto.
const addFormats = (
  "default" in addFormatsModule ? addFormatsModule.default : addFormatsModule
) as typeof addFormatsModule.default;
const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validate = ajv.compile(schema as object);

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type SchemaNode = { properties?: Record<string, SchemaNode> };

function examples(kind: "valid" | "invalid"): Array<[string, Json]> {
  const dir = resolve(contracts, "examples", kind);
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => [f, JSON.parse(readFileSync(resolve(dir, f), "utf8")) as Json]);
}

/** Quita lo que el schema no declara: lo que debe quedar tras el `strip` de Zod (D112). */
function knownOnly(value: Json, node: SchemaNode): Json {
  if (value === null || typeof value !== "object" || Array.isArray(value) || !node.properties) {
    return value;
  }
  const out: Record<string, Json> = {};
  for (const [key, child] of Object.entries(node.properties)) {
    const v = value[key];
    if (v !== undefined) out[key] = knownOnly(v, child);
  }
  return out;
}

describe("contracts/examples", () => {
  it("hay ejemplos válidos e inválidos", () => {
    expect(examples("valid").length).toBeGreaterThan(0);
    expect(examples("invalid").length).toBeGreaterThan(0);
  });

  describe.each(examples("valid"))("válido %s", (_name, event) => {
    it("pasa el schema", () => {
      expect(validate(event), JSON.stringify(validate.errors)).toBe(true);
    });

    it("pasa el Zod y conserva todo lo conocido", () => {
      const parsed = usageEventV1Schema.safeParse(event);
      expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
      expect(parsed.data).toEqual(knownOnly(event, schema as SchemaNode));
    });
  });

  describe.each(examples("invalid"))("inválido %s", (_name, event) => {
    it("lo rechaza el schema", () => {
      expect(validate(event)).toBe(false);
    });

    it("lo rechaza el Zod", () => {
      expect(usageEventV1Schema.safeParse(event).success).toBe(false);
    });
  });

  it("los campos desconocidos se ignoran, no se rechazan (D112)", () => {
    const entry = examples("valid").find(([name]) => name === "unknown-fields.json");
    expect(entry).toBeDefined();
    const event = entry?.[1] as Record<string, Json>;
    expect(event.futureField).toBeDefined();
    const parsed = usageEventV1Schema.parse(event);
    expect(parsed).not.toHaveProperty("futureField");
    expect(parsed.tokens).not.toHaveProperty("cacheWrite24h");
    expect(parsed.context).not.toHaveProperty("worktree");
  });
});
