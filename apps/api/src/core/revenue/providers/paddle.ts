import {
  MAX_PAGES,
  ProviderError,
  SESSION_METADATA_KEY,
  type HttpGet,
  type PaymentSource,
  type ProviderPayment,
} from "./types.js";

/**
 * Paddle Billing, read with an API key that has `transaction.read` and
 * `adjustment.read` (field names as in the API reference, read 8 Dec 2026).
 *
 * A completed transaction is a payment; an approved refund or chargeback
 * adjustment is a negative row against it. The amount is what the customer
 * paid, tax included (`grand_total`, the total after discount, tax and
 * credits; `total` on rows from before that field), the same definition as
 * every other provider, although Paddle as merchant of record keeps the tax:
 * a tax-exclusive figure cannot be stated for Stripe, and two definitions on
 * one dashboard are worse than one. The visit rides in `custom_data` as
 * `webyz_session_id` (Paddle.js `customData`). Paddle copies custom data to
 * the subscription and on to every renewal, so on a transaction that no
 * browser started the id names a visit from months ago and is ignored.
 *
 * Paddle limits requests per calling address, not per key (240 a minute),
 * so every connected site shares one budget; pages are fetched one at a time.
 */
const LIVE = "https://api.paddle.com";
const SANDBOX = "https://sandbox-api.paddle.com";

/** developer.paddle.com supported currencies: these have no minor unit. */
const ZERO_DECIMAL = new Set(["JPY", "KRW", "CLP"]);

export const paddleAmount = (minor: string | number | null | undefined, currency: string): number => {
  const value = Number(minor ?? 0);
  if (!Number.isFinite(value)) return 0;
  return ZERO_DECIMAL.has(currency.toUpperCase()) ? value : value / 100;
};

type Totals = { total?: string | null; grand_total?: string | null } | null | undefined;

type Transaction = {
  id: string;
  status: string;
  customer_id?: string | null;
  currency_code: string;
  origin?: string | null;
  custom_data?: Record<string, unknown> | null;
  billed_at?: string | null;
  created_at?: string | null;
  details?: { totals?: Totals } | null;
};

type Adjustment = {
  id: string;
  action: string;
  status: string;
  transaction_id?: string | null;
  customer_id?: string | null;
  currency_code: string;
  totals?: Totals;
  created_at: string;
};

const paid = (totals: Totals, currency: string): number =>
  paddleAmount(totals?.grand_total ?? totals?.total, currency);

/** Money leaving (negative) or coming back (positive) for each adjustment action that moves money. */
const ADJUSTMENT_SIGN: Record<string, 1 | -1> = { refund: -1, chargeback: -1, chargeback_reverse: 1 };

/** Pure: Paddle's two lists for a window to payments. */
export const mapPaddle = (transactions: Transaction[], adjustments: Adjustment[]): ProviderPayment[] => {
  const payments: ProviderPayment[] = [];

  for (const txn of transactions) {
    if (txn.status !== "completed" && txn.status !== "paid") continue;
    const at = txn.billed_at ?? txn.created_at;
    const amount = paid(txn.details?.totals, txn.currency_code);
    if (!at || !(amount > 0)) continue;
    const recurring = Boolean(txn.origin?.startsWith("subscription_"));
    const claimed = txn.custom_data?.[SESSION_METADATA_KEY];
    payments.push({
      id: txn.id,
      kind: "payment",
      at: new Date(at),
      amount,
      currency: txn.currency_code.toUpperCase(),
      refs: [],
      sessionId: !recurring && typeof claimed === "string" ? claimed : null,
      customerId: txn.customer_id ?? null,
      recurring,
    });
  }

  for (const adjustment of adjustments) {
    const sign = ADJUSTMENT_SIGN[adjustment.action];
    if (!sign || adjustment.status !== "approved") continue;
    const amount = Math.abs(paid(adjustment.totals, adjustment.currency_code));
    if (!(amount > 0)) continue;
    payments.push({
      id: adjustment.id,
      kind: sign < 0 ? "refund" : "reversal",
      at: new Date(adjustment.created_at),
      amount: sign * amount,
      currency: adjustment.currency_code.toUpperCase(),
      refs: [],
      parentId: adjustment.transaction_id ?? null,
      customerId: adjustment.customer_id ?? null,
    });
  }
  return payments.filter((payment) => !Number.isNaN(payment.at.getTime()));
};

type Page<T> = { data?: T[]; meta?: { pagination?: { next?: string | null; has_more?: boolean } } };

export const paddleSource = (key: string, get: HttpGet): PaymentSource => {
  const headers = { Authorization: `Bearer ${key}` };

  // A current key names its environment; a key from before May 2025 does
  // not, so it is tried against live and then the sandbox.
  let base: string | null = key.startsWith("pdl_sdbx_") ? SANDBOX : key.startsWith("pdl_live_") ? LIVE : null;
  const resolveBase = async (): Promise<string> => {
    if (base) return base;
    try {
      await get(`${LIVE}/event-types`, headers);
      base = LIVE;
    } catch (err) {
      if (!(err instanceof ProviderError) || err.kind !== "auth") throw err;
      await get(`${SANDBOX}/event-types`, headers);
      base = SANDBOX;
    }
    return base;
  };

  /** Follows `meta.pagination.next`, only ever on the host the key belongs to. */
  const pages = async <T>(first: string, keepGoing: (rows: T[]) => boolean = () => true): Promise<T[]> => {
    const host = await resolveBase();
    const all: T[] = [];
    let url: string | null = `${host}${first}`;
    for (let page = 0; url && page < MAX_PAGES; page++) {
      const body = (await get(url, headers)) as Page<T>;
      const data = Array.isArray(body?.data) ? body.data : null;
      if (!data) throw new ProviderError("Paddle returned a response that is not a list.");
      all.push(...data);
      const next = body.meta?.pagination?.next;
      const more = Boolean(body.meta?.pagination?.has_more) && data.length > 0 && keepGoing(data);
      url = more && typeof next === "string" && next.startsWith(`${host}/`) ? next : null;
    }
    return all;
  };

  return {
    async verify() {
      const host = await resolveBase();
      await get(`${host}/transactions?per_page=1`, headers);
      await get(`${host}/adjustments?per_page=1`, headers);
      return { label: host === SANDBOX ? "Paddle (sandbox)" : "Paddle" };
    },

    async list(from, to) {
      const start = from.toISOString();
      const end = to.toISOString();
      const transactions = await pages<Transaction>(
        `/transactions?status=completed,paid&per_page=30&order_by=billed_at[ASC]&billed_at[GTE]=${start}&billed_at[LT]=${end}`,
      );
      // Adjustments cannot be filtered by date, only ordered by id, and ids
      // run in creation order: read newest first and stop at the window.
      const adjustments = await pages<Adjustment>(
        `/adjustments?action=refund,chargeback,chargeback_reverse&per_page=50&order_by=id[DESC]`,
        (rows) => rows[rows.length - 1].created_at >= start,
      );
      return mapPaddle(
        transactions,
        adjustments.filter((a) => a.created_at >= start && a.created_at < end),
      );
    },
  };
};
