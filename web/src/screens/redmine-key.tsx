import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { ApiError, problemType, unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { Button } from "../components/ui/button.tsx";
import { Field, Input } from "../components/ui/input.tsx";
import { problemText } from "./catalog-queries.ts";
import { type KeyState, keyState, type RedmineKey } from "./timesheet-model.ts";

export const KEY_QUERY = ["redmine-key"] as const;

/**
 * `GET /v1/me/credentials/redmine` (D162): la clave sin el secreto; `null` si no hay (404). `state`
 * resume si Forge puede enviar horas: `missing`, `invalid` (Redmine respondió 401) o `unavailable`
 * (el servidor no tiene Redmine).
 */
export const useRedmineKey = () => {
  const { api } = useApp();
  const query = useQuery<RedmineKey | null>({
    queryKey: KEY_QUERY,
    queryFn: async () => {
      const result = await api.GET("/v1/me/credentials/redmine");
      if (result.response.status === 404) return null;
      return unwrap(result);
    },
    retry: retryKey,
  });
  return { query, state: keyState(query.data, problemType(query.error)) satisfies KeyState };
};

/** Un servidor sin Redmine, o un 4xx, no cambia reintentando; lo demás (red, otro 5xx) sí. */
export const retryKey = (failures: number, error: Error): boolean => {
  if (failures >= 2) return false;
  if (!(error instanceof ApiError)) return true;
  return error.status >= 500 && problemType(error) !== "urn:forge:tracker-not-configured";
};

/** Clave de la API de Redmine: 40 caracteres hexadecimales (Mi cuenta › Clave de acceso a la API). */
const KEY_FORMAT = /^[0-9a-f]{40}$/i;

/**
 * Pegar o cambiar la clave (D18, D120): validación en línea y, al guardar, el servidor la comprueba
 * contra Redmine y envía las horas pendientes (D162).
 */
export function RedmineKeyForm(props: {
  onCancel?: (() => void) | undefined;
  onSaved?: (() => void) | undefined;
}) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const id = useId();
  const [draft, setDraft] = useState("");
  const value = draft.trim();
  const wellFormed = KEY_FORMAT.test(value);
  const save = useMutation({
    mutationFn: async () =>
      unwrap(await api.PUT("/v1/me/credentials/redmine", { body: { apiKey: value } })),
    onSuccess: async (saved) => {
      queryClient.setQueryData(KEY_QUERY, saved);
      setDraft("");
      // Se envían las horas pendientes: el estado de los días y el contador cambian.
      await Promise.all(
        [["me"], ["timesheets"], ["timesheet-day"]].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      );
      props.onSaved?.();
    },
  });
  const hint = save.error
    ? saveError(save.error)
    : value && !wellFormed
      ? "Son 40 caracteres, números y letras de la a a la f."
      : "En Redmine, Mi cuenta. Se guarda cifrada.";
  const bad = !!save.error || (!!value && !wellFormed);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (wellFormed && !save.isPending) save.mutate();
      }}
    >
      <Field
        label="Clave de acceso a la API"
        htmlFor={id}
        error={bad ? hint : null}
        hint={hint}
        className="max-w-[440px]"
      >
        <Input
          id={id}
          className="mono"
          autoComplete="off"
          spellCheck={false}
          placeholder="40 caracteres"
          value={draft}
          aria-invalid={bad}
          aria-describedby={`${id}-hint`}
          onChange={(e) => {
            setDraft(e.target.value);
            save.reset();
          }}
        />
      </Field>
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={!wellFormed || save.isPending}>
          {save.isPending ? "Comprobando…" : "Guardar clave"}
        </Button>
        {props.onCancel ? (
          <Button variant="ghost" onClick={props.onCancel}>
            Cancelar
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/** Por qué no se ha guardado la clave: Redmine no contesta (502), Forge no lo tiene o falla él. */
export const saveError = (error: unknown): string => {
  if (problemType(error) === "urn:forge:tracker-not-configured") {
    return "Este servidor de Forge no está conectado a Redmine.";
  }
  if (error instanceof ApiError && error.status === 502) {
    return "Redmine no responde ahora. Tu clave no se ha guardado: prueba en un momento.";
  }
  if (error instanceof ApiError && error.status === 503) {
    return "Forge no responde ahora. Tu clave no se ha guardado: prueba en un momento.";
  }
  return problemText(error, "No se ha podido guardar la clave.");
};
