import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ReleaseCache } from "../../application/ports.ts";
import type { CliVersion } from "../../domain/release.ts";

/**
 * Caché en disco del contenedor: `<dir>/<versión>/<nombre>` (D134). Versión y nombre llegan ya
 * validados con su patrón, así que no pueden salir de `dir`. Se escribe en un temporal y se
 * renombra: un fichero a medias nunca queda con su nombre final.
 */
export const diskReleaseCache = (dir: string): ReleaseCache => ({
  async get(version: CliVersion, name: string) {
    const bytes = await readFile(join(dir, version, name)).catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return null;
      throw e;
    });
    return bytes ? new Uint8Array(bytes) : null;
  },
  async put(version: CliVersion, name: string, bytes: Uint8Array) {
    const folder = join(dir, version);
    await mkdir(folder, { recursive: true });
    const tmp = join(folder, `.${name}.${process.pid}.${Date.now()}.tmp`);
    await writeFile(tmp, bytes);
    await rename(tmp, join(folder, name));
  },
});
