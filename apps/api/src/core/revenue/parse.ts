import type { TrackingPayload } from "../../ingest/types.js";

/**
 * Revenue on a custom event.
 *
 * A site sends it as three flat properties, because properties are flat keys
 * of the payload (schemas/tracking.schema.ts refuses nested objects):
 *
 *   webyz.event("Purchase", { revenue: 49.99, currency: "USD", order_id: "A-1001" })
 *
 * `revenue` is in the currency's main unit (49.99, not 4999), negative for a
 * refund. `currency` is an ISO 4217 code and defaults to the site's reporting
 * currency. `order_id` is optional and makes the event idempotent
 * (order-dedup.ts).
 *
 * Nothing here is silent: a value that cannot be read leaves all three keys
 * as ordinary properties, so the mistake shows in the event's Properties tab
 * instead of becoming a wrong number. Umami turns an unknown currency into
 * USD and PostHog counts it as zero; both hide the bug from the person who
 * could fix it.
 */
export const REVENUE_KEYS = ["revenue", "currency", "order_id"] as const;

/** Amounts beyond this are a units mistake or an attack, not a sale. */
export const MAX_REVENUE = 1e12;
export const MAX_ORDER_ID_LENGTH = 100;

const CURRENCIES: ReadonlySet<string> = new Set(Intl.supportedValuesOf("currency"));

/** An ISO 4217 code this runtime knows, upper-cased; null for anything else. */
export const normalizeCurrency = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  return CURRENCIES.has(code) ? code : null;
};

export const isCurrency = (value: unknown): boolean => normalizeCurrency(value) !== null;

/** Plain decimal notation only: "49.99", "-5", never "1e3", "49,99" or "12abc". */
const DECIMAL = /^-?\d{1,13}(\.\d{1,8})?$/;

export const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

const parseAmount = (value: unknown): number | null => {
  let amount: number;
  if (typeof value === "number") amount = value;
  else if (typeof value === "string" && DECIMAL.test(value.trim())) amount = Number(value.trim());
  else return null;
  if (!Number.isFinite(amount) || Math.abs(amount) >= MAX_REVENUE) return null;
  amount = round4(amount);
  return amount === 0 ? null : amount;
};

export type ParsedRevenue = {
  amount: number;
  /** Null when the event named no currency: the site's own is meant. */
  currency: string | null;
  orderId: string;
};

/** The revenue an event carries, or null when it carries none that can be read. */
export const parseRevenue = (payload: TrackingPayload): ParsedRevenue | null => {
  if (payload.t !== "event") return null;
  const raw = payload.revenue;
  if (raw === undefined || raw === null || raw === "") return null;

  const amount = parseAmount(raw);
  if (amount === null) return null;

  let currency: string | null = null;
  const rawCurrency = payload.currency;
  if (rawCurrency !== undefined && rawCurrency !== null && rawCurrency !== "") {
    currency = normalizeCurrency(rawCurrency);
    if (currency === null) return null;
  }

  const rawOrder = payload.order_id;
  const orderId =
    typeof rawOrder === "string" || typeof rawOrder === "number"
      ? String(rawOrder).trim().slice(0, MAX_ORDER_ID_LENGTH)
      : "";

  return { amount, currency, orderId };
};
