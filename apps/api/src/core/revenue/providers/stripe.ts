import {
  MAX_PAGES,
  ProviderError,
  SESSION_METADATA_KEY,
  type HttpGet,
  type PaymentSource,
  type ProviderPayment,
} from "./types.js";

/**
 * Stripe, read with a restricted key that can read Charges, Refunds, Disputes
 * and Checkout Sessions (field names as in the API reference, read 8 Dec 2026).
 *
 * A charge is a payment; a refund is its own row, and so is a chargeback (a
 * dispute): Stripe takes the disputed amount when the chargeback is opened
 * and gives it back only if the seller wins, so an open or lost dispute is a
 * negative row, and winning adds a `reversal` row dated when Stripe returned
 * the money. An inquiry (`warning_*`) and a
 * `prevented` dispute move no money and are not rows. Amounts are the charge
 * as paid, tax included. Neither knows which visit
 * it came from: that rides on the Checkout Session, as `client_reference_id`
 * (the only thing a Payment Link can carry) or as `metadata.webyz_session_id`,
 * and Stripe does not copy session metadata onto the charge. So sessions are
 * read too and joined to charges: by payment intent in payment mode, and in
 * subscription mode, where the session has no payment intent, by the same
 * customer's first charge within a day of the session being opened. Metadata
 * placed on the payment intent (`payment_intent_data.metadata`) is copied to
 * the charge by Stripe and wins when present.
 */
const BASE = "https://api.stripe.com/v1";

/** docs.stripe.com/currencies: amounts in these are whole units. */
const ZERO_DECIMAL = new Set([
  "BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF", "VND", "VUV", "XAF", "XOF", "XPF",
]);
/** Not listed on that page any more; these are the ISO three-decimal currencies. */
const THREE_DECIMAL = new Set(["BHD", "JOD", "KWD", "OMR", "TND"]);

/** Stripe's integer amount in main units. UGX is sent as a two-decimal value, as the page's special case says. */
export const stripeAmount = (amount: number, currency: string): number => {
  const code = currency.toUpperCase();
  if (ZERO_DECIMAL.has(code)) return amount;
  return amount / (THREE_DECIMAL.has(code) ? 1000 : 100);
};

type Listed<T> = { data?: T[]; has_more?: boolean };

type Charge = {
  id: string;
  amount: number;
  currency: string;
  created: number;
  paid: boolean;
  status: string;
  metadata?: Record<string, string> | null;
  payment_intent?: string | { id: string } | null;
  customer?: string | { id: string } | null;
};

type Refund = {
  id: string;
  amount: number;
  currency: string;
  created: number;
  status?: string | null;
  charge?: string | { id: string } | null;
};

type Session = {
  id: string;
  created: number;
  client_reference_id?: string | null;
  metadata?: Record<string, string> | null;
  payment_intent?: string | { id: string } | null;
  customer?: string | { id: string } | null;
  payment_status?: string;
};

type Dispute = {
  id: string;
  amount: number;
  currency: string;
  created: number;
  status: string;
  charge?: string | { id: string } | null;
  /** Stripe's ledger entries for the dispute: the withdrawal, and the return if it was won. */
  balance_transactions?: Array<{ created?: number; amount?: number; reporting_category?: string }> | null;
};

/**
 * When Stripe gave a won dispute's money back: its `dispute_reversal` ledger
 * entry, else any entry that credits the balance, else (the list did not
 * carry the entries) the day the dispute was opened, which puts the money
 * back where it was taken.
 */
const wonAt = (dispute: Dispute): number => {
  const entries = dispute.balance_transactions ?? [];
  const reversal =
    entries.find((entry) => entry.reporting_category === "dispute_reversal") ??
    entries.find((entry) => (entry.amount ?? 0) > 0);
  return reversal?.created ?? dispute.created;
};

/** Dispute statuses under which Stripe holds no money: inquiries, and disputes resolved before a chargeback. */
const NO_FUNDS_MOVED = /^(warning_|prevented$)/;

/**
 * A dispute takes two to three months to decide, long after the window it
 * was created in was read, so every sync reads this far back for them.
 */
export const DISPUTE_LOOKBACK_DAYS = 120;

const idOf = (value: string | { id: string } | null | undefined): string | null =>
  typeof value === "string" ? value : (value?.id ?? null);

const DAY_SECONDS = 86_400;

/** Pure: Stripe's lists for a window to payments. */
export const mapStripe = (
  charges: Charge[],
  refunds: Refund[],
  sessions: Session[],
  disputes: Dispute[] = [],
): ProviderPayment[] => {
  const paid = charges.filter((c) => c.paid && c.status === "succeeded" && c.amount > 0);

  const linked = sessions
    .filter((s) => s.payment_status !== "unpaid")
    .map((s) => ({
      id: s.id,
      created: s.created,
      sessionId: s.metadata?.[SESSION_METADATA_KEY] || s.client_reference_id || null,
      paymentIntent: idOf(s.payment_intent),
      customer: idOf(s.customer),
    }));
  const byIntent = new Map(linked.filter((s) => s.paymentIntent).map((s) => [s.paymentIntent!, s]));

  // Subscription mode: each such session takes its customer's first charge
  // made within a day of the session opening that no payment intent claimed.
  const bySubscriptionCharge = new Map<string, (typeof linked)[number]>();
  const unclaimed = [...paid]
    .filter((c) => !byIntent.has(idOf(c.payment_intent) ?? ""))
    .sort((a, b) => a.created - b.created);
  for (const session of linked.filter((s) => !s.paymentIntent && s.customer).sort((a, b) => a.created - b.created)) {
    const charge = unclaimed.find(
      (c) =>
        !bySubscriptionCharge.has(c.id) &&
        idOf(c.customer) === session.customer &&
        c.created >= session.created &&
        c.created < session.created + DAY_SECONDS,
    );
    if (charge) bySubscriptionCharge.set(charge.id, session);
  }

  const payments: ProviderPayment[] = paid.map((charge) => {
    const intent = idOf(charge.payment_intent);
    const session = (intent ? byIntent.get(intent) : undefined) ?? bySubscriptionCharge.get(charge.id);
    return {
      id: charge.id,
      kind: "payment",
      at: new Date(charge.created * 1000),
      amount: stripeAmount(charge.amount, charge.currency),
      currency: charge.currency.toUpperCase(),
      refs: [intent, session?.id].filter((ref): ref is string => Boolean(ref)),
      sessionId: charge.metadata?.[SESSION_METADATA_KEY] || session?.sessionId || null,
      customerId: idOf(charge.customer),
      // Nothing started this charge in a browser: a renewal or an invoice.
      recurring: !session && !charge.metadata?.[SESSION_METADATA_KEY],
    };
  });

  for (const refund of refunds) {
    if (refund.status !== "succeeded" || !(refund.amount > 0)) continue;
    payments.push({
      id: refund.id,
      kind: "refund",
      at: new Date(refund.created * 1000),
      amount: -stripeAmount(refund.amount, refund.currency),
      currency: refund.currency.toUpperCase(),
      refs: [],
      parentId: idOf(refund.charge),
    });
  }

  for (const dispute of disputes) {
    if (NO_FUNDS_MOVED.test(dispute.status) || !(dispute.amount > 0)) continue;
    payments.push({
      id: dispute.id,
      kind: "refund",
      at: new Date(dispute.created * 1000),
      amount: -stripeAmount(dispute.amount, dispute.currency),
      currency: dispute.currency.toUpperCase(),
      refs: [],
      parentId: idOf(dispute.charge),
    });
    if (dispute.status === "won") {
      payments.push({
        id: `${dispute.id}:won`,
        kind: "reversal",
        at: new Date(wonAt(dispute) * 1000),
        amount: stripeAmount(dispute.amount, dispute.currency),
        currency: dispute.currency.toUpperCase(),
        refs: [],
        parentId: idOf(dispute.charge),
      });
    }
  }
  return payments;
};

export const stripeSource = (key: string, get: HttpGet): PaymentSource => {
  const headers = { Authorization: `Bearer ${key}` };

  /** Every object of a list endpoint in [from, to), following `starting_after`. */
  const listAll = async <T extends { id: string }>(path: string, from: number, to: number, extra = ""): Promise<T[]> => {
    const all: T[] = [];
    let after = "";
    for (let page = 0; page < MAX_PAGES; page++) {
      const url = `${BASE}/${path}?limit=100&created[gte]=${from}&created[lt]=${to}${extra}${after ? `&starting_after=${encodeURIComponent(after)}` : ""}`;
      const body = (await get(url, headers)) as Listed<T>;
      const data = Array.isArray(body?.data) ? body.data : null;
      if (!data) throw new ProviderError("Stripe returned a response that is not a list.");
      all.push(...data);
      if (!body.has_more || data.length === 0) return all;
      after = data[data.length - 1].id;
    }
    throw new ProviderError("Stripe returned more pages than one window can hold.");
  };

  return {
    async verify() {
      // The reads the sync makes, so a key missing one is refused now with
      // the provider's own 403 rather than at the first sync.
      for (const path of ["charges", "refunds", "disputes", "checkout/sessions"]) {
        await get(`${BASE}/${path}?limit=1`, headers);
      }
      return { label: /^(rk|sk)_test_/.test(key) ? "Stripe (test mode)" : "Stripe" };
    },

    async list(from, to) {
      const start = Math.floor(from.getTime() / 1000);
      const end = Math.floor(to.getTime() / 1000);
      const [charges, refunds, disputes, sessions] = await Promise.all([
        listAll<Charge>("charges", start, end),
        listAll<Refund>("refunds", start, end),
        listAll<Dispute>("disputes", start - DISPUTE_LOOKBACK_DAYS * DAY_SECONDS, end),
        // A session is opened before it is paid: look a day further back.
        listAll<Session>("checkout/sessions", start - DAY_SECONDS, end, "&status=complete"),
      ]);
      return mapStripe(charges, refunds, sessions, disputes);
    },
  };
};
