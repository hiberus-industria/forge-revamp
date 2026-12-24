// Dominio del envío de horas (D70, D160): qué hacer con cada tarea-día según lo enviado y lo que hay
// en el gestor, la reconciliación por la marca `[Forge]` y el comentario de la entrada.
import { describe, expect, it } from "vitest";
import {
  COMMENTS_MAX,
  dayExportStatus,
  type ExportRow,
  entryComments,
  hoursOf,
  planExport,
  type TrackerEntry,
} from "../../src/modules/timesheets/domain/time-entry-export.ts";

const row = (r: Partial<ExportRow> = {}): ExportRow => ({
  taskExternalId: "4902",
  hours: 2,
  comments: "[Forge] #56 Login",
  externalId: null,
  sentComments: null,
  ...r,
});

const entry = (e: Partial<TrackerEntry> & { externalId: string }): TrackerEntry => ({
  taskExternalId: "4902",
  hours: 2,
  forge: true,
  ...e,
});

describe("dayExportStatus", () => {
  const facts = { rejected: false, transient: false, pending: false };

  it("lo rechazado manda sobre lo que Forge repite solo, y eso sobre lo que queda en cola", () => {
    expect(dayExportStatus({ rejected: true, transient: true, pending: true })).toBe("failed");
    expect(dayExportStatus({ ...facts, transient: true, pending: true })).toBe("retrying");
    expect(dayExportStatus({ ...facts, pending: true })).toBe("pending");
    expect(dayExportStatus(facts)).toBe("sent");
  });
});

describe("planExport", () => {
  it("sin entrada de Forge para la tarea: crea", () => {
    expect(planExport(row(), [], new Set())).toEqual({ kind: "create" });
  });

  it("reconcilia: adopta la entrada [Forge] de la misma tarea en vez de duplicarla", () => {
    expect(planExport(row(), [entry({ externalId: "7" })], new Set())).toEqual({
      kind: "update",
      externalId: "7",
    });
  });

  it("nunca adopta una entrada de la persona sin la marca, ni la de otra tarea", () => {
    const entries = [
      entry({ externalId: "7", forge: false }),
      entry({ externalId: "8", taskExternalId: "4797" }),
    ];
    expect(planExport(row(), entries, new Set())).toEqual({ kind: "create" });
  });

  it("no adopta una entrada que ya es de otra fila de Forge", () => {
    expect(planExport(row(), [entry({ externalId: "7" })], new Set(["7"]))).toEqual({
      kind: "create",
    });
  });

  it("enviada y sin cambios: nada que hacer", () => {
    const r = row({ externalId: "7", sentComments: "[Forge] #56 Login" });
    expect(planExport(r, [entry({ externalId: "7" })], new Set())).toEqual({
      kind: "none",
      externalId: "7",
    });
  });

  it("otras horas u otro comentario: PUT", () => {
    const r = row({ externalId: "7", sentComments: "[Forge] #56 Login" });
    expect(planExport({ ...r, hours: 3 }, [entry({ externalId: "7" })], new Set())).toEqual({
      kind: "update",
      externalId: "7",
    });
    expect(
      planExport({ ...r, comments: "[Forge] #57 Otro" }, [entry({ externalId: "7" })], new Set()),
    ).toEqual({ kind: "update", externalId: "7" });
  });

  it("enviada pero no está ese día en el gestor: PUT (si se borró, el 404 la recrea)", () => {
    const r = row({ externalId: "7", sentComments: "[Forge] #56 Login" });
    expect(planExport(r, [], new Set())).toEqual({ kind: "update", externalId: "7" });
  });

  it("0 h: borra la suya o la que adopte; sin ninguna, nada", () => {
    expect(planExport(row({ hours: 0, externalId: "7" }), [], new Set())).toEqual({
      kind: "delete",
      externalId: "7",
    });
    expect(planExport(row({ hours: 0 }), [entry({ externalId: "9" })], new Set())).toEqual({
      kind: "delete",
      externalId: "9",
    });
    expect(planExport(row({ hours: 0 }), [], new Set())).toEqual({
      kind: "none",
      externalId: null,
    });
  });
});

describe("entryComments", () => {
  it("la marca y las issues por número, sin repetir", () => {
    expect(
      entryComments([
        { number: 57, title: "Exportar  CSV" },
        { number: 56, title: "Login" },
        { number: 57, title: "Exportar CSV" },
      ]),
    ).toBe("[Forge] #56 Login; #57 Exportar CSV");
  });

  it("sin issues (asignada a mano a la tarea): solo la marca", () => {
    expect(entryComments([])).toBe("[Forge]");
  });

  it("recortado a 255 caracteres", () => {
    const long = entryComments(
      Array.from({ length: 20 }, (_, i) => ({ number: i + 1, title: "x".repeat(30) })),
    );
    expect(long.length).toBe(COMMENTS_MAX);
    expect(long.startsWith("[Forge] #1 ")).toBe(true);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("hoursOf", () => {
  it("minutos en cuartos de hora a horas con dos decimales", () => {
    expect(hoursOf(105)).toBe(1.75);
    expect(hoursOf(15)).toBe(0.25);
    expect(hoursOf(0)).toBe(0);
  });
});
