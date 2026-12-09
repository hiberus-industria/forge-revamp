/**
 * Resultado de una operación que puede fallar de forma esperada (D128).
 *
 * Regla del repo: un fallo **esperado** (validación, regla de negocio, recurso ausente, respuesta
 * externa no válida, configuración incorrecta) se devuelve como `Result`; las excepciones quedan
 * para lo **inesperado** (bugs, invariantes rotas, fallos de infraestructura que nadie puede
 * tratar). El error es un tipo cerrado (unión de literales u objetos con `kind`), nunca `Error`.
 */
export type Result<T, E> = Ok<T> | Err<E>;
export interface Ok<T> {
  readonly ok: true;
  readonly value: T;
}
export interface Err<E> {
  readonly ok: false;
  readonly error: E;
}

/** `Result` de una operación asíncrona. */
export type AsyncResult<T, E> = Promise<Result<T, E>>;

export const ok = <T>(value: T): Ok<T> => ({ ok: true, value });
export const err = <E>(error: E): Err<E> => ({ ok: false, error });

export const map = <T, U, E>(r: Result<T, E>, f: (value: T) => U): Result<U, E> =>
  r.ok ? ok(f(r.value)) : r;

export const mapErr = <T, E, F>(r: Result<T, E>, f: (error: E) => F): Result<T, F> =>
  r.ok ? r : err(f(r.error));

/** Encadena otra operación que puede fallar; el primer error corta la cadena. */
export const andThen = <T, U, E, F>(
  r: Result<T, E>,
  f: (value: T) => Result<U, F>,
): Result<U, E | F> => (r.ok ? f(r.value) : r);

/** `andThen` para una operación asíncrona. */
export const andThenAsync = async <T, U, E, F>(
  r: Result<T, E>,
  f: (value: T) => AsyncResult<U, F>,
): AsyncResult<U, E | F> => (r.ok ? f(r.value) : r);

export const match = <T, E, R>(
  r: Result<T, E>,
  handlers: { ok: (value: T) => R; err: (error: E) => R },
): R => (r.ok ? handlers.ok(r.value) : handlers.err(r.error));

export const unwrapOr = <T, E>(r: Result<T, E>, fallback: T): T => (r.ok ? r.value : fallback);

/** Todos los valores, o el primer error. */
export const all = <T, E>(results: readonly Result<T, E>[]): Result<T[], E> => {
  const values: T[] = [];
  for (const r of results) {
    if (!r.ok) return r;
    values.push(r.value);
  }
  return ok(values);
};

/**
 * Solo en los bordes (adaptadores, integraciones, `main/`): convierte una API que lanza en un
 * `Result`, traduciendo la excepción a un error del dominio con `onError`.
 */
export const fromThrowable = <T, E>(f: () => T, onError: (cause: unknown) => E): Result<T, E> => {
  try {
    return ok(f());
  } catch (cause) {
    return err(onError(cause));
  }
};

/** `fromThrowable` para promesas. */
export const fromPromise = async <T, E>(
  promise: Promise<T> | (() => Promise<T>),
  onError: (cause: unknown) => E,
): AsyncResult<T, E> => {
  try {
    return ok(await (typeof promise === "function" ? promise() : promise));
  } catch (cause) {
    return err(onError(cause));
  }
};
