// API pública del módulo identity: lo único que pueden importar otros módulos y main/.
import type { Database } from "../../shared/db/client.ts";
import type { Clock } from "../../shared/kernel/index.ts";
import { postgresPersonRepository } from "./adapters/out/postgres-person-repository.ts";
import { type Authenticate, authenticate } from "./application/authenticate.ts";
import type { IdentityProvider } from "./application/ports.ts";

export { type AuthenticatedEnv, meRoutes, requirePerson } from "./adapters/in/http.ts";
export type {
  Authenticate,
  AuthenticationError,
  CurrentPerson,
} from "./application/authenticate.ts";
export type { IdentityProvider } from "./application/ports.ts";
export type { Person, PersonId, Role, VerifiedIdentity } from "./domain/person.ts";

export interface IdentityModule {
  readonly authenticate: Authenticate;
}

export const createIdentityModule = (deps: {
  db: Database;
  identityProvider: IdentityProvider;
  clock: Clock;
}): IdentityModule => ({
  authenticate: authenticate({
    identityProvider: deps.identityProvider,
    persons: postgresPersonRepository(deps.db),
    clock: deps.clock,
  }),
});
