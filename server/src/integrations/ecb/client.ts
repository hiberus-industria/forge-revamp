// Cliente fino del BCE: `eurofxref-hist-90d.xml` (lo diario y los huecos cortos) y
// `eurofxref-hist.xml` (la carga inicial y los huecos de más de 90 días).
import type { FxSource, SourceError } from "../../modules/pricing/index.ts";
import { andThen, mapErr } from "../../shared/kernel/index.ts";
import { fetchText } from "../http/fetch-text.ts";
import { translateEcb } from "./translator.ts";

const BASE = "https://www.ecb.europa.eu/stats/eurofxref";
const FILES = { recent: "eurofxref-hist-90d.xml", history: "eurofxref-hist.xml" } as const;
/** El histórico completo pesa unos 7 MB (2026-12). */
const MAX_BYTES = 64 * 1024 * 1024;

export const ecbSource = (
  opts: { baseUrl?: string; fetch?: typeof fetch; timeoutMs?: number } = {},
): FxSource => ({
  async fetch(range) {
    const body = await fetchText(`${opts.baseUrl ?? BASE}/${FILES[range]}`, {
      maxBytes: MAX_BYTES,
      accept: "application/xml",
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    });
    const xml = mapErr(
      body,
      (e): SourceError =>
        e.kind === "too_large"
          ? { kind: "invalid_format", reason: `BCE: más de ${e.limit} bytes` }
          : { kind: "unavailable", reason: `BCE: ${e.reason}` },
    );
    return andThen(xml, translateEcb);
  },
});
