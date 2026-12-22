import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { ApiError, unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { Button } from "../components/ui/button.tsx";
import { Field, Input } from "../components/ui/input.tsx";
import { problemText } from "./catalog-queries.ts";
import { type KeyState, keyState, type RedmineKey } from "./timesheet-model.ts";

export const KEY_QUERY = ["redmine-key"] as const;

/**
 * `GET /v1/me/credentials/redmine` (D162): la clave sin el secreto; `null` si no hay (404). `state`
 * resume si Forge puede enviar horas: `missing`, `invalid` (Redmine respondió 401) o `unavailable`
 * (el servidor no tiene Redmine, 503).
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
    // Un servidor sin Redmine (503) no cambia reintentando.
    retry: (failures, error) => !(error instanceof ApiError && error.status < 600) && failures < 2,
  });
  const status = query.error instanceof ApiError ? query.error.status : null;
  return { query, state: keyState(query.data, status) satisfies KeyState };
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

const saveError = (error: unknown): string => {
  const status = error instanceof ApiError ? error.status : null;
  if (status === 502 || status === 503) {
    return "Redmine no responde ahora. Tu clave no se ha guardado: prueba en un momento.";
  }
  return problemText(error, "No se ha podido guardar la clave.");
};
