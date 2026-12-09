import { v7 } from "uuid";

/** Identificador opaco con marca de tipo: `Id<"Person">` no se confunde con `Id<"Device">`. */
export type Id<Brand extends string> = string & { readonly __brand: Brand };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Genera un uuid v7 (ordenable por tiempo). Solo desde application/adapters: el dominio recibe los ids. */
export const newId = <Brand extends string>(): Id<Brand> => v7() as Id<Brand>;

export const isUuid = (value: string): boolean => UUID.test(value);

export const parseId = <Brand extends string>(value: string): Id<Brand> | null =>
  isUuid(value) ? (value.toLowerCase() as Id<Brand>) : null;
