import { InMemoryWebStorage, UserManager, WebStorageStateStore } from "oidc-client-ts";

/**
 * Sesión OIDC de la SPA (Authorization Code + PKCE con `forge-web`, 10 § Seguridad).
 *
 * - Los tokens viven solo en memoria: nada en `localStorage` ni en `sessionStorage`.
 * - Al recargar no hay tokens: la SPA vuelve a pedir el login a Keycloak con una redirección de
 *   página completa. Con la sesión de Keycloak viva, vuelve sin pedir nada (su cookie es de su
 *   dominio y va en la navegación de primer nivel, así que no depende de cookies de terceros).
 * - Durante la sesión, el token se renueva con el refresh token, sin iframes.
 * - En `sessionStorage` solo queda, mientras dura la redirección, el `state` y el `code_verifier`
 *   de PKCE (los borra la vuelta del login).
 */
export interface Session {
  /** Token de acceso vigente, o `null` si ha caducado y aún no se ha renovado. */
  accessToken(): string | null;
  /** Vuelve a Keycloak para recuperar la sesión, y luego a la misma ruta. */
  signIn(): Promise<void>;
  signOut(): Promise<void>;
}

export type SessionError =
  | { readonly kind: "config_unavailable"; readonly status: number | null }
  | { readonly kind: "sign_in_failed"; readonly message: string };

export type SessionStart =
  | { readonly kind: "signed_in"; readonly session: Session }
  | { readonly kind: "redirecting" }
  | { readonly kind: "failed"; readonly error: SessionError };

/** Ruta a la que vuelve Keycloak tras el login (registrada en `forge-web` con esta misma ruta). */
export const CALLBACK_PATH = "/auth/callback";

interface WebConfig {
  readonly issuer: string;
  readonly clientId: string;
}

interface ReturnState {
  readonly returnTo: string;
}

const isWebConfig = (value: unknown): value is WebConfig =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as WebConfig).issuer === "string" &&
  typeof (value as WebConfig).clientId === "string";

const loadConfig = async (): Promise<WebConfig | SessionError> => {
  const response = await fetch("/v1/web/config").catch(() => null);
  if (!response?.ok) return { kind: "config_unavailable", status: response?.status ?? null };
  const body: unknown = await response.json().catch(() => null);
  return isWebConfig(body) ? body : { kind: "config_unavailable", status: response.status };
};

/** Solo rutas de la propia SPA: nada de redirecciones abiertas a otro origen. */
export const safeReturnTo = (value: unknown): string =>
  typeof value === "string" &&
  value.startsWith("/") &&
  !value.startsWith("//") &&
  !value.startsWith(CALLBACK_PATH)
    ? value
    : "/";

const currentPath = (): string =>
  safeReturnTo(`${window.location.pathname}${window.location.search}`);

const message = (error: unknown): string =>
  error instanceof Error ? error.message : "Error desconocido";

export const startSession = async (): Promise<SessionStart> => {
  const config = await loadConfig();
  if ("kind" in config) return { kind: "failed", error: config };

  const origin = window.location.origin;
  const manager = new UserManager({
    authority: config.issuer,
    client_id: config.clientId,
    redirect_uri: `${origin}${CALLBACK_PATH}`,
    post_logout_redirect_uri: `${origin}/`,
    response_type: "code",
    scope: "openid profile email",
    userStore: new WebStorageStateStore({ store: new InMemoryWebStorage() }),
    stateStore: new WebStorageStateStore({ store: window.sessionStorage }),
    automaticSilentRenew: true,
    monitorSession: false,
    loadUserInfo: false,
  });

  const signIn = (returnTo: string): Promise<void> =>
    manager.signinRedirect({ state: { returnTo } satisfies ReturnState });

  let accessToken: string | null = null;
  manager.events.addUserLoaded((user) => {
    accessToken = user.access_token;
  });
  manager.events.addAccessTokenExpired(() => {
    accessToken = null;
  });
  // Sin refresh token válido (la sesión de Keycloak acabó), de vuelta al login.
  manager.events.addSilentRenewError(() => {
    accessToken = null;
    void signIn(currentPath());
  });

  const session: Session = {
    accessToken: () => accessToken,
    signIn: () => signIn(currentPath()),
    signOut: () => manager.signoutRedirect(),
  };

  if (window.location.pathname === CALLBACK_PATH) {
    const user = await manager.signinRedirectCallback().catch((error: unknown) => message(error));
    if (typeof user === "string")
      return { kind: "failed", error: { kind: "sign_in_failed", message: user } };
    accessToken = user.access_token;
    const state = user.state as Partial<ReturnState> | undefined;
    window.history.replaceState(null, "", safeReturnTo(state?.returnTo));
    return { kind: "signed_in", session };
  }

  const redirected = await signIn(currentPath()).then(
    () => null,
    (error: unknown) => message(error),
  );
  if (redirected !== null) {
    return { kind: "failed", error: { kind: "sign_in_failed", message: redirected } };
  }
  return { kind: "redirecting" };
};
