// Cliente fino de models.dev: descarga `api.json` y lo pasa al traductor.
import type { PriceCatalogSource, SourceError } from "../../modules/pricing/index.ts";
import { andThen, fromThrowable, mapErr } from "../../shared/kernel/index.ts";
import { fetchText } from "../http/fetch-text.ts";
import { translateModelsDev } from "./translator.ts";

/** `api.json` pesa unos 7 MB (2026-12); el límite deja margen para que crezca. */
const MAX_BYTES = 64 * 1024 * 1024;

export const modelsDevSource = (
  opts: { url?: string; fetch?: typeof fetch; timeoutMs?: number } = {},
): PriceCatalogSource => ({
  async fetch() {
    const body = await fetchText(opts.url ?? "https://models.dev/api.json", {
      maxBytes: MAX_BYTES,
      accept: "application/json",
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    });
    const text = mapErr(
      body,
      (e): SourceError =>
        e.kind === "too_large"
          ? { kind: "invalid_format", reason: `models.dev: más de ${e.limit} bytes` }
          : { kind: "unavailable", reason: `models.dev: ${e.reason}` },
    );
    const json = andThen(text, (t) =>
      fromThrowable(
        () => JSON.parse(t) as unknown,
        (): SourceError => ({ kind: "invalid_format", reason: "models.dev: JSON no válido" }),
      ),
    );
    return andThen(json, translateModelsDev);
  },
});
