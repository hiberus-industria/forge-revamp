// Petición GET a una fuente externa con la política de D138: tiempo máximo por llamada (30 s por
// defecto, cuerpo incluido) y límite de tamaño. Los reintentos no van aquí: los hace pg-boss por job.
import { type AsyncResult, err, fromPromise, ok } from "../../shared/kernel/index.ts";

/** Tiempo máximo de una llamada a un sistema externo (D138). */
export const EXTERNAL_CALL_TIMEOUT_MS = 30_000;

export type FetchTextError =
  | { readonly kind: "unavailable"; readonly reason: string }
  | { readonly kind: "too_large"; readonly limit: number };

export interface FetchTextOptions {
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly maxBytes: number;
  readonly accept?: string;
}

const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export const fetchText = async (
  url: string,
  opts: FetchTextOptions,
): AsyncResult<string, FetchTextError> => {
  const doFetch = opts.fetch ?? fetch;
  const signal = AbortSignal.timeout(opts.timeoutMs ?? EXTERNAL_CALL_TIMEOUT_MS);
  const res = await fromPromise(
    doFetch(url, {
      headers: { Accept: opts.accept ?? "*/*", "User-Agent": "forge-server" },
      redirect: "follow",
      signal,
    }),
    (e): FetchTextError => ({ kind: "unavailable", reason: reasonOf(e) }),
  );
  if (!res.ok) return res;
  const response = res.value;
  if (!response.ok) {
    await response.body?.cancel();
    return err({ kind: "unavailable", reason: `HTTP ${response.status}` });
  }
  if (Number(response.headers.get("content-length") ?? "NaN") > opts.maxBytes) {
    await response.body?.cancel();
    return err({ kind: "too_large", limit: opts.maxBytes });
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  if (!reader) return ok("");
  for (;;) {
    const chunk = await fromPromise(
      reader.read(),
      (e): FetchTextError => ({ kind: "unavailable", reason: reasonOf(e) }),
    );
    if (!chunk.ok) return chunk;
    if (chunk.value.done) break;
    size += chunk.value.value.byteLength;
    if (size > opts.maxBytes) {
      await reader.cancel();
      return err({ kind: "too_large", limit: opts.maxBytes });
    }
    chunks.push(chunk.value.value);
  }
  return ok(Buffer.concat(chunks).toString("utf8"));
};
