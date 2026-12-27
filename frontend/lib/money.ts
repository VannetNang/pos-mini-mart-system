/** Fallback tax percent for the instant cart preview. The store settings and the server are the source of truth. */
const ENV_TAX_RATE = Number(process.env.NEXT_PUBLIC_TAX_RATE ?? "0");
export const TAX_RATE_PERCENT = Number.isFinite(ENV_TAX_RATE) ? ENV_TAX_RATE : 0;

export function toCents(amount: number): number {
  return Math.round(amount * 100);
}

export function fromCents(cents: number): number {
  return cents / 100;
}

export interface PricedLine {
  price: number;
  quantity: number;
}

export interface Totals {
  subTotal: number;
  tax: number;
  total: number;
}

/**
 * Preview totals computed in integer cents (no floating point drift).
 * Matches the backend OrderCalculationService; the quote endpoint confirms it.
 */
export function previewTotals(lines: PricedLine[], taxRatePercent: number = TAX_RATE_PERCENT): Totals {
  const subCents = lines.reduce(
    (sum, line) => sum + toCents(line.price) * line.quantity,
    0,
  );
  const taxCents = Math.round((subCents * taxRatePercent) / 100);

  return {
    subTotal: fromCents(subCents),
    tax: fromCents(taxCents),
    total: fromCents(subCents + taxCents),
  };
}
