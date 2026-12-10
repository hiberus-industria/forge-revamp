import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { type AsyncResult, err, fromPromise, ok } from "../kernel/index.ts";

const gunzipAsync = promisify(gunzip);

export type BodyError =
  | { readonly kind: "too_large" }
  | { readonly kind: "unsupported_encoding"; readonly encoding: string }
  | { readonly kind: "malformed" };

export interface BodyLimits {
  /** Bytes tal como llegan (comprimidos si hay `Content-Encoding: gzip`). */
  readonly maxRawBytes: number;
  /** Bytes una vez descomprimidos. */
  readonly maxDecodedBytes: number;
}

const readUpTo = async (
  stream: ReadableStream<Uint8Array> | null,
  max: number,
): AsyncResult<Buffer, BodyError> => {
  if (!stream) return ok(Buffer.alloc(0));
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return err({ kind: "too_large" });
    }
    chunks.push(value);
  }
  return ok(Buffer.concat(chunks));
};

/**
 * Lee el cuerpo cortando en cuanto pasa del límite, sin leer ni descomprimir más (10 § Seguridad).
 * Admite `Content-Encoding: gzip`.
 */
export const readLimitedBody = async (
  request: Request,
  limits: BodyLimits,
): AsyncResult<string, BodyError> => {
  const encoding = (request.headers.get("content-encoding") ?? "identity").trim().toLowerCase();
  if (encoding !== "identity" && encoding !== "gzip") {
    return err({ kind: "unsupported_encoding", encoding });
  }
  const gzip = encoding === "gzip";
  const raw = await readUpTo(request.body, gzip ? limits.maxRawBytes : limits.maxDecodedBytes);
  if (!raw.ok || !gzip) return raw.ok ? ok(raw.value.toString("utf8")) : raw;
  const decoded = await fromPromise(
    gunzipAsync(raw.value, { maxOutputLength: limits.maxDecodedBytes }),
    (cause): BodyError =>
      cause instanceof RangeError ? { kind: "too_large" } : { kind: "malformed" },
  );
  return decoded.ok ? ok(decoded.value.toString("utf8")) : decoded;
};
