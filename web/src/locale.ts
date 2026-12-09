// Formato de la UI (es-ES, `1.234,56 €`). Placeholder del workspace hasta P2.1a.
const euro = new Intl.NumberFormat("es-ES", {
  style: "currency",
  currency: "EUR",
  useGrouping: "always",
});

export function formatEuro(amount: number): string {
  return euro.format(amount);
}
