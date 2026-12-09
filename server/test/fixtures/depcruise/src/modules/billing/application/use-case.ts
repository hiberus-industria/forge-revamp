// Viola core-no-adapters: application importa un adaptador.
import { repo } from "../../identity/adapters/out/repo.ts";
// Correcto: API pública de otro módulo.
import { person } from "../../identity/index.ts";
export const useCase = repo + person;
