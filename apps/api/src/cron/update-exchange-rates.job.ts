import { EXCHANGE_RATE_URLS } from "../config/env.js";
import { updateExchangeRates } from "../core/revenue/rates-updater.js";

export async function updateExchangeRatesJob(): Promise<void | "skipped"> {
  if (EXCHANGE_RATE_URLS.length === 0) {
    console.log("[cron] update-exchange-rates skipped: no source configured");
    return "skipped";
  }
  console.log("[cron] update exchange rates job");
  await updateExchangeRates();
}
