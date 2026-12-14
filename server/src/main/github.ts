// GitHub App desde la configuración (P2.3c). Sin id o sin clave, Forge arranca sin GitHub (una
// imagen nueva arranca con el compose anterior, D126) y lo avisa; una clave que no se puede leer
// es un error de configuración.
import type { GithubAppConfig } from "../integrations/github/client.ts";
import { parsePrivateKey } from "../integrations/github/client.ts";
import type { InvalidConfig } from "../shared/config/env.ts";
import { err, ok, type Result } from "../shared/kernel/index.ts";

export const githubConfig = (env: {
  FORGE_GITHUB_APP_ID?: string | undefined;
  FORGE_GITHUB_APP_PRIVATE_KEY?: string | undefined;
  FORGE_GITHUB_ORG: string;
}): Result<GithubAppConfig | null, InvalidConfig> => {
  const { FORGE_GITHUB_APP_ID: appId, FORGE_GITHUB_APP_PRIVATE_KEY: privateKey } = env;
  if (appId === undefined || privateKey === undefined) return ok(null);
  if (parsePrivateKey(privateKey) === null) {
    return err({
      kind: "invalid_config",
      issues: [
        "FORGE_GITHUB_APP_PRIVATE_KEY: no es una clave privada PEM (tal cual, con \\n o en base64)",
      ],
    });
  }
  return ok({ appId, privateKey, org: env.FORGE_GITHUB_ORG });
};
