import type { AsyncResult } from "../../../shared/kernel/index.ts";
import type { CliVersion } from "../domain/release.ts";

/** Fallos esperados al leer el origen de las releases. */
export type ReleaseSourceError =
  | { readonly kind: "not_found" }
  | { readonly kind: "too_large"; readonly limit: number }
  | { readonly kind: "unavailable"; readonly reason: string };

/** Origen de las releases publicadas del CLI (la ACL de GitHub lo implementa, D134). */
export interface ReleaseSource {
  /** Versiones publicadas (sin borradores ni previas). */
  listVersions(): AsyncResult<CliVersion[], ReleaseSourceError>;
  /** Un fichero de la release; `name` ya está validado con su patrón. */
  fetchFile(
    version: CliVersion,
    name: string,
    maxBytes: number,
  ): AsyncResult<Uint8Array, ReleaseSourceError>;
}

/** Caché de ficheros ya verificados (disco del contenedor; se rellena sola tras un redespliegue). */
export interface ReleaseCache {
  get(version: CliVersion, name: string): Promise<Uint8Array | null>;
  put(version: CliVersion, name: string, bytes: Uint8Array): Promise<void>;
}
