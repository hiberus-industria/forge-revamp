// ACL de las GitHub Releases del repositorio (D134): lista las releases `cli-v*` y descarga sus
// ficheros. Las URL las construye siempre el servidor (nunca se copian de la petición) y solo
// apuntan a GitHub; la descarga tiene límite de tamaño y de tiempo.
import { z } from "zod";
import type { ReleaseSource, ReleaseSourceError } from "../../modules/distribution/index.ts";
import { type CliVersion, parseCliVersion } from "../../modules/distribution/index.ts";
import { type AsyncResult, err, fromPromise, ok } from "../../shared/kernel/index.ts";

const TAG = /^cli-v(\d+\.\d+\.\d+)$/;
const releasesSchema = z.array(
  z.object({ tag_name: z.string(), draft: z.boolean(), prerelease: z.boolean() }),
);

export interface GitHubReleasesOptions {
  /** `owner/name` del repositorio público con las releases. */
  readonly repository: string;
  readonly fetch?: typeof fetch;
  /** Bases de la API y de las descargas (los tests apuntan a un servidor local). */
  readonly apiBase?: string;
  readonly downloadBase?: string;
  readonly timeoutMs?: number;
}

const unavailable = (reason: string): ReleaseSourceError => ({ kind: "unavailable", reason });

/** Lee el cuerpo hasta `maxBytes`; si pasa, corta la descarga. */
const readLimited = async (
  res: Response,
  maxBytes: number,
): AsyncResult<Uint8Array, ReleaseSourceError> => {
  const declared = Number(res.headers.get("content-length") ?? "NaN");
  if (declared > maxBytes) {
    await res.body?.cancel();
    return err({ kind: "too_large", limit: maxBytes });
  }
  if (!res.body) return ok(new Uint8Array());
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = res.body.getReader();
  for (;;) {
    const chunk = await fromPromise(reader.read(), (e) => unavailable(String(e)));
    if (!chunk.ok) return chunk;
    if (chunk.value.done) break;
    size += chunk.value.value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return err({ kind: "too_large", limit: maxBytes });
    }
    chunks.push(chunk.value.value);
  }
  return ok(Buffer.concat(chunks));
};

export const gitHubCliReleases = (opts: GitHubReleasesOptions): ReleaseSource => {
  const doFetch = opts.fetch ?? fetch;
  const api = opts.apiBase ?? "https://api.github.com";
  const downloads = opts.downloadBase ?? "https://github.com";
  const timeout = opts.timeoutMs ?? 60_000;
  const [owner = "", name = ""] = opts.repository.split("/");
  const repo = `${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;

  const get = (url: string, accept: string) =>
    fromPromise(
      doFetch(url, {
        headers: {
          Accept: accept,
          "User-Agent": "forge-server",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        redirect: "follow",
        signal: AbortSignal.timeout(timeout),
      }),
      (e) => unavailable(e instanceof Error ? e.message : String(e)),
    );

  return {
    async listVersions() {
      const res = await get(
        `${api}/repos/${repo}/releases?per_page=100`,
        "application/vnd.github+json",
      );
      if (!res.ok) return res;
      if (!res.value.ok) {
        await res.value.body?.cancel();
        return err(unavailable(`GitHub releases: HTTP ${res.value.status}`));
      }
      const body = await readLimited(res.value, 5 * 1024 * 1024);
      if (!body.ok)
        return body.error.kind === "too_large" ? err(unavailable("listing too large")) : body;
      const json = await fromPromise(
        async () => JSON.parse(Buffer.from(body.value).toString("utf8")) as unknown,
        () => unavailable("GitHub releases: invalid JSON"),
      );
      if (!json.ok) return json;
      const parsed = releasesSchema.safeParse(json.value);
      if (!parsed.success) return err(unavailable("GitHub releases: unexpected shape"));
      const versions: CliVersion[] = [];
      for (const r of parsed.data) {
        const m = TAG.exec(r.tag_name);
        const v = m?.[1] ? parseCliVersion(m[1]) : null;
        if (v && !r.draft && !r.prerelease) versions.push(v);
      }
      return ok(versions);
    },

    async fetchFile(version, file, maxBytes) {
      const url = `${downloads}/${repo}/releases/download/cli-v${version}/${encodeURIComponent(file)}`;
      const res = await get(url, "application/octet-stream");
      if (!res.ok) return res;
      if (res.value.status === 404) {
        await res.value.body?.cancel();
        return err({ kind: "not_found" });
      }
      if (!res.value.ok) {
        await res.value.body?.cancel();
        return err(unavailable(`GitHub download: HTTP ${res.value.status}`));
      }
      return readLimited(res.value, maxBytes);
    },
  };
};
