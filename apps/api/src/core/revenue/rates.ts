import fs from "fs-extra";
import path from "path";

import { LISTS_DIR } from "../bots/list-files.js";
import { round4 } from "./parse.js";

/**
 * Exchange rates, for turning what a site was paid into its reporting
 * currency.
 *
 * A table is "units of each currency per one euro", the shape the European
 * Central Bank publishes its daily reference rates in. The live copy is a
 * JSON file beside the other daily downloads (`geo/exchange-rates.json`,
 * written by rates-updater.ts); `SEED_RATES` below serves until the first
 * download and on an install without network egress, so a conversion never
 * waits on the network and ingest never fails for want of a rate (Plausible
 * raises there and loses the event).
 *
 * Rates are a reporting convenience, not accounting: an amount is converted
 * once, with the latest table, when its event arrives.
 */
export type RateTable = {
  /** The day the rates were published, YYYY-MM-DD. */
  date: string;
  /** Units per euro, EUR itself included as 1. */
  rates: Record<string, number>;
};

/** ECB euro foreign exchange reference rates of 7 Dec 2026. */
export const SEED_RATES: RateTable = {
  date: "2026-12-07",
  rates: {
    EUR: 1, USD: 1.0865, JPY: 174.31, CZK: 24.387, DKK: 7.4734, GBP: 0.8367, HUF: 369.35,
    PLN: 4.43, RON: 5.3491, SEK: 11.214, CHF: 0.9259, ISK: 137.0, NOK: 10.744, TRY: 55.4345,
    AUD: 1.6482, BRL: 6.1798, CAD: 1.5447, CNY: 7.2423, HKD: 8.5116, IDR: 19963.79, ILS: 3.582,
    INR: 100.751, KRW: 1425.84, MXN: 21.5174, MYR: 4.5231, NZD: 2.0119, PHP: 69.724, SGD: 1.4051,
    THB: 36.783, ZAR: 18.9007,
  },
};

export const RATES_FILE = path.join(LISTS_DIR, "exchange-rates.json");

const validTable = (value: unknown): value is RateTable => {
  if (!value || typeof value !== "object") return false;
  const table = value as RateTable;
  return (
    typeof table.date === "string" &&
    !!table.rates &&
    typeof table.rates === "object" &&
    table.rates.EUR === 1 &&
    Object.values(table.rates).every((rate) => typeof rate === "number" && Number.isFinite(rate) && rate > 0)
  );
};

/** The file is re-read this often, so every process follows the one that downloads. */
const RELOAD_MS = 10 * 60_000;

let cached: { table: RateTable; at: number } | null = null;
let override: RateTable | null = null;

/** Pins the table (null restores the file). Tests only. */
export const setRatesForTests = (table: RateTable | null): void => {
  override = table;
  cached = null;
};

/** Forgets the copy in memory; the updater calls it after writing the file. */
export const reloadRates = (): void => {
  cached = null;
};

/** The current table: the downloaded file when it is readable and sane, else the seed. */
export const getRates = async (): Promise<RateTable> => {
  if (override) return override;
  if (cached && Date.now() - cached.at < RELOAD_MS) return cached.table;
  let table = SEED_RATES;
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(RATES_FILE, "utf8"));
    if (validTable(parsed) && parsed.date >= SEED_RATES.date) table = parsed;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error("Exchange rates file unreadable, using the built-in table", err);
    }
  }
  cached = { table, at: Date.now() };
  return table;
};

/** `amount` of `from` in `to`, or null when either currency has no rate. */
export const convert = (table: RateTable, amount: number, from: string, to: string): number | null => {
  if (from === to) return amount;
  const fromRate = table.rates[from];
  const toRate = table.rates[to];
  if (!fromRate || !toRate) return null;
  return round4((amount / fromRate) * toRate);
};

/**
 * Multipliers that turn one unit of each known currency into `target`, as the
 * two parallel arrays a ClickHouse `transform` takes. `target` itself is
 * always present with 1, so a site whose currency has no rate still sums its
 * own amounts.
 */
export const multipliersTo = (table: RateTable, target: string): { codes: string[]; factors: number[] } => {
  const codes = [target];
  const factors = [1];
  const targetRate = table.rates[target];
  if (!targetRate) return { codes, factors };
  for (const [code, rate] of Object.entries(table.rates)) {
    if (code === target) continue;
    codes.push(code);
    factors.push(targetRate / rate);
  }
  return { codes, factors };
};
