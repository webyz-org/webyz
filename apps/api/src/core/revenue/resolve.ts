import { convert, type RateTable } from "./rates.js";
import type { ParsedRevenue } from "./parse.js";

/** What an event row stores about its revenue (migration 015). */
export type EventRevenue = {
  /** What the site sent. */
  sourceAmount: number;
  sourceCurrency: string;
  /** The same money in the site's reporting currency, when a rate was known. */
  amount: number;
  currency: string;
  orderId: string;
};

/**
 * Settles the currency of a parsed amount and converts it for reporting.
 *
 * `siteCurrency` is undefined when the site could not be read (ingest fails
 * open while Postgres is down). An amount with no currency of its own and no
 * site to borrow one from is dropped, because guessing a currency invents
 * money. When no rate is known the reporting pair repeats the source pair:
 * the read converts it once a rate exists and reports it as unconverted until
 * then, so nothing is lost and nothing is silently counted at 1:1.
 */
export const resolveRevenue = (
  parsed: ParsedRevenue,
  siteCurrency: string | undefined,
  table: RateTable,
): EventRevenue | null => {
  const sourceCurrency = parsed.currency ?? siteCurrency;
  if (!sourceCurrency) return null;

  const source = {
    sourceAmount: parsed.amount,
    sourceCurrency,
    orderId: parsed.orderId,
  };
  if (!siteCurrency || siteCurrency === sourceCurrency) {
    return { ...source, amount: parsed.amount, currency: sourceCurrency };
  }
  const converted = convert(table, parsed.amount, sourceCurrency, siteCurrency);
  return converted === null
    ? { ...source, amount: parsed.amount, currency: sourceCurrency }
    : { ...source, amount: converted, currency: siteCurrency };
};
