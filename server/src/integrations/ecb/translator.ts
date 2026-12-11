// ACL del BCE (04 § ACL de precios): traduce los ficheros `eurofxref-*.xml` a tipos publicados
// EUR→USD por día. Puro, sin I/O. El formato es fijo y pequeño: se lee sin librería XML, buscando
// cada `<Cube time="…">` y su `<Cube currency="USD" rate="…"/>`; el resto de monedas se ignora.
import type { PublishedRate, SourceError } from "../../modules/pricing/index.ts";
import { err, ok, parseDay, type Result } from "../../shared/kernel/index.ts";

const DAY_BLOCK = /<Cube\s+time=["'](\d{4}-\d{2}-\d{2})["']\s*>([\s\S]*?)<\/Cube>/g;
const USD = /<Cube\s+currency=["']USD["']\s+rate=["'](\d+(?:\.\d+)?)["']\s*\/>/;

export const translateEcb = (xml: string): Result<PublishedRate[], SourceError> => {
  if (!xml.includes("eurofxref")) {
    return err({ kind: "invalid_format", reason: "BCE: no es un fichero eurofxref" });
  }
  const rates: PublishedRate[] = [];
  for (const [, time = "", block = ""] of xml.matchAll(DAY_BLOCK)) {
    const day = parseDay(time);
    const rate = USD.exec(block)?.[1];
    // Un día sin USD (nunca ha pasado) se salta: se arrastra el anterior.
    if (day && rate && Number(rate) > 0) rates.push({ day, eurUsd: rate });
  }
  if (rates.length === 0) {
    return err({ kind: "invalid_format", reason: "BCE: ningún día con tipo USD" });
  }
  return ok(rates.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0)));
};
