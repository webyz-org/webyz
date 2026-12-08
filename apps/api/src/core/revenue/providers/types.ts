/**
 * Payment providers a site can connect for revenue.
 *
 * A provider is read, never written: the customer pastes a key that can list
 * payments, and the sync (sync.service.ts) pulls what happened since it last
 * looked. Polling rather than webhooks on purpose: a webhook needs an
 * endpoint registered and a signing secret pasted per site, and still needs
 * a catch-up poll for what it missed, so the poll alone is the smaller thing
 * that is always right. Each provider is one module implementing
 * `PaymentSource` over an injectable `HttpGet`, so its mapping is tested
 * against recorded response shapes without the network.
 */
export const PROVIDERS = ["stripe", "paddle"] as const;
export type Provider = (typeof PROVIDERS)[number];

export const isProvider = (value: unknown): value is Provider =>
  typeof value === "string" && (PROVIDERS as readonly string[]).includes(value);

export const PROVIDER_LABELS: Record<Provider, string> = { stripe: "Stripe", paddle: "Paddle" };

/**
 * The key a checkout carries so a payment can be credited to the visit it
 * came from: the value of `webyz.sessionId()` in the tracker, put into the
 * provider's metadata under this name (Stripe also accepts it as
 * `client_reference_id`).
 */
export const SESSION_METADATA_KEY = "webyz_session_id";

export type ProviderPayment = {
  /** The provider's id for this payment or refund; the idempotency key. */
  id: string;
  /**
   * `reversal` is money coming back that is not a sale: a chargeback the
   * seller won. It adds to revenue and is never counted as an order.
   */
  kind: "payment" | "refund" | "reversal";
  at: Date;
  /**
   * Main units of `currency`; positive for a payment, negative for a refund.
   * Every provider reports the same thing: what the customer paid, tax
   * included, before the provider's fees. Stripe has no tax on a charge, so
   * tax-inclusive is the one definition both can state exactly.
   */
  amount: number;
  /** ISO 4217, upper case. */
  currency: string;
  /** The provider's other ids for the same sale (payment intent, checkout session). */
  refs: string[];
  /** The session id the checkout carried, unverified. */
  sessionId?: string | null;
  /** For a refund: the payment it reverses, whose visit it inherits. */
  parentId?: string | null;
  /** The provider's customer id, to tell buyers apart when no visit is known. */
  customerId?: string | null;
  /** A renewal or other charge made with no checkout. */
  recurring?: boolean;
};

export interface PaymentSource {
  /** Proves the key works and names the account. Throws ProviderError otherwise. */
  verify(): Promise<{ label: string }>;
  /** Every payment and refund created in [from, to). */
  list(from: Date, to: Date): Promise<ProviderPayment[]>;
}

/** GET a JSON document. Rejects with ProviderError. */
export type HttpGet = (url: string, headers: Record<string, string>) => Promise<unknown>;

/**
 * A failure talking to a provider, with a message fit to show the site's
 * owner. `auth` means the key itself was refused, which no retry fixes.
 */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly kind: "auth" | "rate_limit" | "unavailable" | "unexpected" = "unexpected",
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

/** Stops a runaway pagination: no window of ours holds this many pages. */
export const MAX_PAGES = 200;
