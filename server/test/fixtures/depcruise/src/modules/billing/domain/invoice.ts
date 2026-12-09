// Viola domain-pure y module-public-api-only: importa el domain interno de otro módulo.
import { person } from "../../identity/domain/person.ts";
export const invoice = person;
