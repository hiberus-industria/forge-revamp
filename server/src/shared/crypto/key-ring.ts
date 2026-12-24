// Anillo de claves para los secretos de terceros (10 § Seguridad): AES-256-GCM con la versión
// activa; cada secreto cifrado guarda la versión con la que se cifró, así una rotación añade una
// versión, la activa y las filas antiguas se siguen descifrando hasta recifrarlas.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { err, fromThrowable, ok, type Result } from "../kernel/index.ts";

const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface Sealed {
  /** IV (12 bytes) + texto cifrado + etiqueta GCM (16 bytes). */
  readonly ciphertext: Buffer;
  readonly keyVersion: string;
}

export type OpenError = { readonly kind: "unknown_key_version" } | { readonly kind: "corrupt" };

export interface KeyRing {
  /** Versión con la que se cifra lo nuevo: la primera del anillo. */
  readonly active: string;
  seal(plaintext: string): Sealed;
  open(sealed: Sealed): Result<string, OpenError>;
}

/**
 * Variable `FORGE_ENCRYPTION_KEYS`: `versión:clave` separadas por comas, la activa primero
 * (`2:<32 bytes en base64>,1:<…>`). Sin comillas ni JSON para que viaje tal cual en el `.env`.
 */
export const parseKeyRing = (raw: string): Result<KeyRing, string> => {
  const keys = new Map<string, Buffer>();
  for (const part of raw.split(",").map((p) => p.trim())) {
    const match = /^([\w.-]+):(\S+)$/.exec(part);
    if (!match?.[1] || !match[2]) return err("cada clave es versión:base64, separadas por comas");
    const key = Buffer.from(match[2], "base64");
    if (key.length !== 32) return err(`la versión ${match[1]} no tiene 32 bytes en base64`);
    if (keys.has(match[1])) return err(`la versión ${match[1]} está repetida`);
    keys.set(match[1], key);
  }
  const [active] = keys.keys();
  if (active === undefined) return err("sin claves");
  return ok(keyRing(keys, active));
};

const keyRing = (keys: ReadonlyMap<string, Buffer>, active: string): KeyRing => ({
  active,
  seal(plaintext) {
    const key = keys.get(active);
    if (!key) throw new Error("Anillo sin la clave activa");
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return { ciphertext: Buffer.concat([iv, body, cipher.getAuthTag()]), keyVersion: active };
  },
  open({ ciphertext, keyVersion }) {
    const key = keys.get(keyVersion);
    if (!key) return err({ kind: "unknown_key_version" });
    if (ciphertext.length < IV_BYTES + TAG_BYTES) return err({ kind: "corrupt" });
    const iv = ciphertext.subarray(0, IV_BYTES);
    const tag = ciphertext.subarray(ciphertext.length - TAG_BYTES);
    const body = ciphertext.subarray(IV_BYTES, ciphertext.length - TAG_BYTES);
    return fromThrowable(
      () => {
        const decipher = createDecipheriv("aes-256-gcm", key, iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
      },
      (): OpenError => ({ kind: "corrupt" }),
    );
  },
});
