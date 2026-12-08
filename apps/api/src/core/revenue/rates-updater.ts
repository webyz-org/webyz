import axios from "axios";
import fs from "fs-extra";
import path from "path";

import { EXCHANGE_RATE_URLS } from "../../config/env.js";
import { isCurrency } from "./parse.js";
import { RATES_FILE, reloadRates, type RateTable } from "./rates.js";

/**
 * Downloads the daily exchange rates (rates.ts explains what they are for).
 *
 * The default source is the European Central Bank's reference rates: public,
 * no key, about thirty currencies. `EXCHANGE_RATE_URLS` may name others, in
 * order of preference; a currency takes its rate from the first source that
 * has it. Two body shapes are understood, which covers the ECB file and the
 * common JSON services (Open Exchange Rates, exchangerate-api, Frankfurter):
 *
 *   <Cube time='2026-12-07'><Cube currency='USD' rate='1.0865'/>...   (per euro)
 *   { "base": "USD", "date": "2026-12-07", "rates": { "EUR": 0.92, ... } }
 */
const ECB_RATE = /currency=['"]([A-Z]{3})['"]\s+rate=['"]([0-9.]+)['"]/g;
const ECB_DATE = /time=['"](\d{4}-\d{2}-\d{2})['"]/;

/** Rates per euro from one source body, or null when it is neither shape. */
export const parseRates = (body: string): RateTable | null => {
  const text = body.trim();
  const rates: Record<string, number> = { EUR: 1 };
  let date = "";

  if (text.startsWith("<")) {
    date = ECB_DATE.exec(text)?.[1] ?? "";
    for (const match of text.matchAll(ECB_RATE)) rates[match[1]] = Number(match[2]);
  } else {
    let json: Record<string, unknown>;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return null;
    }
    const source = (json.rates ?? json.conversion_rates) as Record<string, unknown> | undefined;
    const base = String(json.base ?? json.base_code ?? "").toUpperCase();
    if (!source || typeof source !== "object" || !base) return null;
    // Everything is re-expressed per euro, so a source quoted in another
    // currency has to say what a euro costs in it.
    const perBase: Record<string, number> = { ...(source as Record<string, number>), [base]: 1 };
    const euro = Number(perBase.EUR);
    if (!Number.isFinite(euro) || euro <= 0) return null;
    for (const [code, value] of Object.entries(perBase)) rates[code.toUpperCase()] = Number(value) / euro;
    if (typeof json.date === "string") date = json.date.slice(0, 10);
  }

  for (const [code, rate] of Object.entries(rates)) {
    if (!isCurrency(code) || !Number.isFinite(rate) || rate <= 0) delete rates[code];
  }
  rates.EUR = 1;
  return { date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : new Date().toISOString().slice(0, 10), rates };
};

/** Fewer currencies than this means a URL served something other than rates. */
const MIN_CURRENCIES = 20;

/**
 * Fetches every configured source and installs the merged table. Returns
 * false, leaving the file on disk in place, when no usable table came back.
 */
export const updateExchangeRates = async (): Promise<boolean> => {
  const merged: RateTable = { date: "", rates: { EUR: 1 } };
  for (const url of EXCHANGE_RATE_URLS) {
    try {
      const res = await axios.get<string>(url, {
        responseType: "text",
        transformResponse: (data) => data,
        timeout: 30_000,
        maxContentLength: 5 * 1024 * 1024,
      });
      const table = parseRates(String(res.data));
      if (!table) throw new Error("not a rate table");
      for (const [code, rate] of Object.entries(table.rates)) merged.rates[code] ??= rate;
      if (table.date > merged.date) merged.date = table.date;
    } catch (err) {
      console.error(`Exchange rates: ${url} failed`, (err as Error).message);
    }
  }

  const count = Object.keys(merged.rates).length;
  if (count < MIN_CURRENCIES) {
    console.error(`Exchange rates: only ${count} currencies parsed, keeping the previous table`);
    return false;
  }

  await fs.ensureDir(path.dirname(RATES_FILE));
  const tmpPath = `${RATES_FILE}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(merged), "utf8");
  await fs.move(tmpPath, RATES_FILE, { overwrite: true });
  reloadRates();
  console.log(`✅ Exchange rates updated (${count} currencies, ${merged.date})`);
  return true;
};
