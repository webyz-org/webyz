/**
 * Provider mapping, pagination and the sync's pure parts. No network: each
 * reader runs over a scripted `HttpGet` answering with the shapes in the
 * providers' API references.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { keyProblem } from "./connections.service.js";
import { mapPaddle, paddleAmount, paddleSource } from "./paddle.js";
import { mapStripe, stripeAmount, stripeSource } from "./stripe.js";
import {
  HISTORY_DAYS,
  OVERLAP_SECONDS,
  WINDOW_DAYS,
  backoffSeconds,
  customerVisitor,
  nextWindow,
  toRows,
} from "./sync.service.js";
import { ProviderError, type HttpGet } from "./types.js";

const DAY = 86_400;
const T0 = 1_780_000_000;
const RATES = { date: "2026-12-07", rates: { EUR: 1, USD: 1.25, GBP: 0.8 } };

test("amounts leave the smallest unit by the currency's own exponent", () => {
  assert.equal(stripeAmount(4999, "usd"), 49.99);
  assert.equal(stripeAmount(5000, "jpy"), 5000);
  assert.equal(stripeAmount(1500, "KWD"), 1.5);
  assert.equal(stripeAmount(500000, "ugx"), 5000); // Stripe's two-decimal special case
  assert.equal(paddleAmount("4999", "USD"), 49.99);
  assert.equal(paddleAmount("5000", "JPY"), 5000);
  assert.equal(paddleAmount(null, "USD"), 0);
  assert.equal(paddleAmount("abc", "USD"), 0);
});

test("stripe: a charge is credited through its checkout session, by payment intent", () => {
  const payments = mapStripe(
    [
      { id: "ch_1", amount: 4999, currency: "usd", created: T0 + 60, paid: true, status: "succeeded", payment_intent: "pi_1", customer: "cus_1" },
      { id: "ch_failed", amount: 100, currency: "usd", created: T0, paid: false, status: "failed" },
    ],
    [],
    [{ id: "cs_1", created: T0, client_reference_id: "visit-a", payment_intent: "pi_1", payment_status: "paid" }],
  );
  assert.equal(payments.length, 1);
  assert.deepEqual(
    { ...payments[0], at: payments[0].at.getTime() },
    {
      id: "ch_1",
      kind: "payment",
      at: (T0 + 60) * 1000,
      amount: 49.99,
      currency: "USD",
      refs: ["pi_1", "cs_1"],
      sessionId: "visit-a",
      customerId: "cus_1",
      recurring: false,
    },
  );
});

test("stripe: session metadata beats client_reference_id, and charge metadata beats both", () => {
  const session = {
    id: "cs_1",
    created: T0,
    client_reference_id: "order-77",
    metadata: { webyz_session_id: "visit-meta" },
    payment_intent: "pi_1",
  };
  const charge = { id: "ch_1", amount: 1000, currency: "eur", created: T0, paid: true, status: "succeeded", payment_intent: "pi_1" };
  assert.equal(mapStripe([charge], [], [session])[0].sessionId, "visit-meta");
  assert.equal(
    mapStripe([{ ...charge, metadata: { webyz_session_id: "visit-charge" } }], [], [session])[0].sessionId,
    "visit-charge",
  );
});

test("stripe: a subscription checkout takes its customer's first charge within a day, a renewal takes nothing", () => {
  const charge = (id: string, created: number, customer: string) => ({
    id, amount: 2900, currency: "usd", created, paid: true, status: "succeeded", payment_intent: `pi_${id}`, customer,
  });
  const payments = mapStripe(
    [charge("first", T0 + 30, "cus_1"), charge("renewal", T0 + 30 * DAY, "cus_1"), charge("other", T0 + 40, "cus_2")],
    [],
    [{ id: "cs_sub", created: T0, client_reference_id: "visit-sub", payment_intent: null, customer: "cus_1" }],
  );
  const by = Object.fromEntries(payments.map((p) => [p.id, p]));
  assert.equal(by.first.sessionId, "visit-sub");
  assert.equal(by.first.recurring, false);
  assert.equal(by.renewal.sessionId, null);
  assert.equal(by.renewal.recurring, true);
  assert.equal(by.other.sessionId, null);
});

test("stripe: only a succeeded refund counts, negative, against its charge", () => {
  const payments = mapStripe(
    [],
    [
      { id: "re_1", amount: 1000, currency: "usd", created: T0, status: "succeeded", charge: "ch_1" },
      { id: "re_2", amount: 500, currency: "usd", created: T0, status: "pending", charge: { id: "ch_1" } },
    ],
    [],
  );
  assert.equal(payments.length, 1);
  assert.equal(payments[0].amount, -10);
  assert.equal(payments[0].kind, "refund");
  assert.equal(payments[0].parentId, "ch_1");
});

test("stripe: lists follow starting_after until has_more is false, and never leave api.stripe.com", async () => {
  const urls: string[] = [];
  const get: HttpGet = async (url, headers) => {
    urls.push(url);
    assert.equal(headers.Authorization, "Bearer rk_test_abc");
    assert.ok(url.startsWith("https://api.stripe.com/v1/"));
    if (url.includes("/charges?") && !url.includes("starting_after")) {
      return { data: [{ id: "ch_1", amount: 100, currency: "usd", created: T0, paid: true, status: "succeeded" }], has_more: true };
    }
    if (url.includes("/charges?")) {
      assert.ok(url.includes("starting_after=ch_1"));
      return { data: [{ id: "ch_2", amount: 200, currency: "usd", created: T0, paid: true, status: "succeeded" }], has_more: false };
    }
    return { data: [], has_more: false };
  };
  const payments = await stripeSource("rk_test_abc", get).list(new Date(T0 * 1000), new Date((T0 + DAY) * 1000));
  assert.deepEqual(payments.map((p) => p.id).sort(), ["ch_1", "ch_2"]);
  assert.equal(urls.filter((u) => u.includes("/charges?")).length, 2);
  // Disputes are read from 120 days earlier: one is decided long after it is opened.
  assert.ok(urls.some((u) => u.includes("/disputes?") && u.includes(`created[gte]=${T0 - 120 * DAY}`)));
  // Sessions are read from a day earlier: one is opened before it is paid.
  assert.ok(urls.some((u) => u.includes("/checkout/sessions?") && u.includes(`created[gte]=${T0 - DAY}`)));
});

test("stripe: verify makes the three reads the sync needs and names test mode", async () => {
  const paths: string[] = [];
  const get: HttpGet = async (url) => (paths.push(new URL(url).pathname), { data: [] });
  assert.deepEqual(await stripeSource("rk_test_abc", get).verify(), { label: "Stripe (test mode)" });
  assert.deepEqual(paths, ["/v1/charges", "/v1/refunds", "/v1/disputes", "/v1/checkout/sessions"]);
  assert.deepEqual(await stripeSource("rk_live_abc", get).verify(), { label: "Stripe" });
  await assert.rejects(
    stripeSource("rk_live_abc", async () => {
      throw new ProviderError("refused", "auth");
    }).verify(),
    ProviderError,
  );
});

test("stripe: a body that is not a list is an error, not an empty window", async () => {
  await assert.rejects(
    stripeSource("rk_test_abc", async () => ({ error: "nope" })).list(new Date(0), new Date(1000)),
    /not a list/,
  );
});

const txn = (over: Record<string, unknown> = {}) => ({
  id: "txn_1",
  status: "completed",
  customer_id: "ctm_1",
  currency_code: "USD",
  origin: "web",
  custom_data: { webyz_session_id: "visit-p" },
  billed_at: "2026-11-01T10:00:00.000Z",
  details: { totals: { total: "5900", tax: "900" } },
  ...over,
});

test("paddle: a payment is what the customer paid, tax included, credited to the visit in custom data", () => {
  const [payment] = mapPaddle([txn()], []);
  assert.equal(payment.amount, 59);
  // A credit lowers what was paid: grand_total wins over total when present.
  const [credited] = mapPaddle([txn({ details: { totals: { total: "5900", tax: "900", grand_total: "4900" } } })], []);
  assert.equal(credited.amount, 49);
  assert.equal(payment.sessionId, "visit-p");
  assert.equal(payment.recurring, false);
  assert.equal(payment.customerId, "ctm_1");
});

test("paddle: a renewal carries the first checkout's custom data and is not credited to it", () => {
  const [renewal] = mapPaddle([txn({ id: "txn_2", origin: "subscription_recurring" })], []);
  assert.equal(renewal.recurring, true);
  assert.equal(renewal.sessionId, null);
});

test("paddle: unfinished and zero transactions are skipped", () => {
  assert.equal(mapPaddle([txn({ status: "billed" }), txn({ status: "draft" })], []).length, 0);
  assert.equal(mapPaddle([txn({ details: { totals: { total: "0", tax: "0" } } })], []).length, 0);
  assert.equal(mapPaddle([txn({ billed_at: null, created_at: null })], []).length, 0);
});

test("paddle: approved refunds and chargebacks are negative, a reversed chargeback comes back, credits are ignored", () => {
  const adjustment = (id: string, action: string, status = "approved") => ({
    id, action, status, transaction_id: "txn_1", currency_code: "USD",
    totals: { total: "1180", tax: "180" }, created_at: "2026-11-02T10:00:00.000Z",
  });
  const payments = mapPaddle(
    [],
    [
      adjustment("adj_1", "refund"),
      adjustment("adj_2", "chargeback"),
      adjustment("adj_3", "chargeback_reverse"),
      adjustment("adj_4", "refund", "pending_approval"),
      adjustment("adj_5", "credit"),
    ],
  );
  assert.deepEqual(
    payments.map((p) => [p.id, p.kind, p.amount, p.parentId]),
    [
      ["adj_1", "refund", -11.8, "txn_1"],
      ["adj_2", "refund", -11.8, "txn_1"],
      ["adj_3", "reversal", 11.8, "txn_1"],
    ],
  );
});

test("paddle: the key picks the host, pages follow `next` on that host only, adjustments stop at the window", async () => {
  const urls: string[] = [];
  const get: HttpGet = async (url) => {
    urls.push(url);
    if (url.includes("/transactions?") && !url.includes("after=")) {
      return {
        data: [txn()],
        meta: { pagination: { has_more: true, next: "https://sandbox-api.paddle.com/transactions?after=txn_1" } },
      };
    }
    if (url.includes("/transactions?")) {
      // A `next` pointing anywhere else must not be followed with the key.
      return { data: [txn({ id: "txn_2" })], meta: { pagination: { has_more: true, next: "https://evil.example/transactions" } } };
    }
    if (url.includes("after=adj")) throw new Error("read past the window");
    return {
      data: [
        { id: "adj_new", action: "refund", status: "approved", transaction_id: "txn_1", currency_code: "USD", totals: { total: "100", tax: "0" }, created_at: "2026-11-05T00:00:00.000Z" },
        { id: "adj_old", action: "refund", status: "approved", transaction_id: "txn_0", currency_code: "USD", totals: { total: "100", tax: "0" }, created_at: "2026-09-01T00:00:00.000Z" },
      ],
      meta: { pagination: { has_more: true, next: "https://sandbox-api.paddle.com/adjustments?after=adj_old" } },
    };
  };
  const payments = await paddleSource("pdl_sdbx_apikey_abc", get).list(
    new Date("2026-11-01T00:00:00Z"),
    new Date("2026-12-01T00:00:00Z"),
  );
  assert.deepEqual(payments.map((p) => p.id), ["txn_1", "txn_2", "adj_new"]);
  assert.ok(urls.every((u) => u.startsWith("https://sandbox-api.paddle.com/")));
});

test("paddle: a key from before the prefixes is tried against live, then the sandbox", async () => {
  const hosts: string[] = [];
  const get: HttpGet = async (url) => {
    hosts.push(new URL(url).host);
    if (url.startsWith("https://api.paddle.com/")) throw new ProviderError("refused", "auth");
    return { data: [] };
  };
  assert.deepEqual(await paddleSource("a".repeat(50), get).verify(), { label: "Paddle (sandbox)" });
  assert.equal(hosts[0], "api.paddle.com");
  assert.ok(hosts.slice(1).every((h) => h === "sandbox-api.paddle.com"));
  assert.deepEqual(await paddleSource("pdl_live_apikey_abc", async () => ({ data: [] })).verify(), { label: "Paddle" });
});

test("a pasted key of the wrong kind is refused with the reason", () => {
  assert.match(keyProblem("stripe", "pk_live_" + "a".repeat(30))!, /publishable/);
  assert.match(keyProblem("stripe", "whsec_" + "a".repeat(30))!, /webhook/);
  assert.match(keyProblem("stripe", "a".repeat(40))!, /rk_live_/);
  assert.equal(keyProblem("stripe", "rk_live_" + "a".repeat(30)), null);
  assert.equal(keyProblem("stripe", "sk_test_" + "a".repeat(30)), null);
  assert.match(keyProblem("stripe", "rk_live_ has a space" + "a".repeat(20))!, /API key/);
  assert.equal(keyProblem("paddle", "pdl_live_apikey_" + "a".repeat(30)), null);
  assert.equal(keyProblem("paddle", "a".repeat(50)), null);
  assert.match(keyProblem("paddle", "pdl_ntfset_" + "a".repeat(30))!, /not a Paddle API key/);
  assert.match(keyProblem("paddle", "live_" + "a".repeat(27))!, /client-side/);
  assert.match(keyProblem("paddle", "short")!, /API key/);
});

test("windows: a year back on first run, an overlap after, never past now", () => {
  const now = new Date("2026-12-08T00:00:00Z");
  const first = nextWindow(null, now)!;
  assert.equal(first.from.getTime(), now.getTime() - HISTORY_DAYS * DAY * 1000);
  assert.equal(first.to.getTime() - first.from.getTime(), WINDOW_DAYS * DAY * 1000);
  assert.equal(first.caughtUp, false);

  const recent = new Date(now.getTime() - 600_000);
  const next = nextWindow(recent, now)!;
  assert.equal(next.from.getTime(), recent.getTime() - OVERLAP_SECONDS * 1000);
  assert.equal(next.to.getTime(), now.getTime());
  assert.equal(next.caughtUp, true);

  assert.equal(nextWindow(now, now), null);
});

test("backoff doubles from ten minutes and stops at a day", () => {
  assert.equal(backoffSeconds(0), 600);
  assert.equal(backoffSeconds(1), 1200);
  assert.equal(backoffSeconds(3), 4800);
  assert.equal(backoffSeconds(50), 86_400);
});

test("rows: a visit is credited only when the session exists; a refund inherits; nothing is guessed", () => {
  const site = { id: "site-1", currency: "USD" };
  const at = new Date("2026-11-01T10:00:00Z");
  const rows = toRows(
    site,
    "stripe",
    [
      { id: "re_1", kind: "refund", at, amount: -10, currency: "USD", refs: [], parentId: "ch_known" },
      { id: "ch_known", kind: "payment", at, amount: 50, currency: "USD", refs: ["pi_1", "pi_1", ""], sessionId: "visit-a", customerId: "cus_1" },
      { id: "ch_forged", kind: "payment", at, amount: 20, currency: "EUR", refs: [], sessionId: "not-a-session", customerId: "cus_2" },
      { id: "re_old", kind: "refund", at, amount: 5, currency: "USD", refs: [], parentId: "ch_stored" },
      { id: "ch_anon", kind: "payment", at, amount: 7, currency: "AED", refs: [] },
      { id: "ch_zero", kind: "payment", at, amount: 0, currency: "USD", refs: [] },
      { id: "ch_bad", kind: "payment", at, amount: 5, currency: "dollars", refs: [] },
    ],
    RATES,
    new Map([["visit-a", "visitor-a"]]),
    new Map([["ch_stored", { sessionId: "visit-old", userId: "visitor-old" }]]),
  );
  const by = Object.fromEntries(rows.map((r) => [r.transaction_id, r]));
  assert.deepEqual(Object.keys(by).sort(), ["ch_anon", "ch_forged", "ch_known", "re_1", "re_old"]);

  assert.equal(by.ch_known.session_id, "visit-a");
  assert.equal(by.ch_known.user_id, "visitor-a");
  assert.deepEqual(by.ch_known.refs, ["pi_1"]);
  assert.equal(by.ch_known.revenue_amount, "50.0000");

  // The refund arrived before its payment in the list and still inherits.
  assert.equal(by.re_1.session_id, "visit-a");
  assert.equal(by.re_1.revenue_amount, "-10.0000");
  // A refund's sign is the kind's, whatever the reader sent.
  assert.equal(by.re_old.revenue_amount, "-5.0000");
  assert.equal(by.re_old.session_id, "visit-old");

  // A session id nobody recorded credits nothing; the buyer is still one buyer.
  assert.equal(by.ch_forged.session_id, "");
  assert.equal(by.ch_forged.user_id, customerVisitor("site-1", "stripe", "cus_2"));
  assert.equal(by.ch_forged.revenue_amount, "25.0000"); // 20 EUR at 1.25
  assert.equal(by.ch_forged.revenue_currency, "USD");
  assert.equal(by.ch_forged.revenue_source_amount, "20.0000");
  assert.equal(by.ch_forged.revenue_source_currency, "EUR");

  // No rate: kept in its own currency for the read to convert or report.
  assert.equal(by.ch_anon.revenue_currency, "AED");
  assert.equal(by.ch_anon.revenue_amount, "7.0000");
  assert.equal(by.ch_anon.user_id, "");
});

test("rows: a customer's later payments inherit the visit of their first attributed one", () => {
  const site = { id: "site-1", currency: "USD" };
  const day = (n: number) => new Date(Date.parse("2026-06-01T10:00:00Z") + n * 86_400_000);
  const pay = (id: string, n: number, over: Record<string, unknown> = {}) => ({
    id, kind: "payment" as const, at: day(n), amount: 29, currency: "USD", refs: [], customerId: "cus_1", ...over,
  });
  const sessions = new Map([["visit-first", "visitor-1"], ["visit-later", "visitor-9"]]);

  // In one batch, listed newest first as Stripe does: the renewal still finds the first payment.
  const rows = toRows(
    site,
    "stripe",
    [
      pay("ch_renew_2", 60, { recurring: true }),
      pay("ch_renew_1", 30, { recurring: true }),
      pay("ch_first", 0, { sessionId: "visit-first" }),
      pay("ch_stranger", 31, { customerId: "cus_2", recurring: true }),
      pay("ch_guest", 32, { customerId: null }),
    ],
    RATES,
    sessions,
    new Map(),
  );
  const by = Object.fromEntries(rows.map((r) => [r.transaction_id, r]));
  const hash = customerVisitor("site-1", "stripe", "cus_1");
  for (const id of ["ch_first", "ch_renew_1", "ch_renew_2"]) {
    assert.equal(by[id].session_id, "visit-first", id);
    assert.equal(by[id].user_id, "visitor-1", id); // one buyer, not three
    assert.equal(by[id].customer, hash, id);
  }
  // Another customer, and a payment with no customer, inherit nothing.
  assert.equal(by.ch_stranger.session_id, "");
  assert.equal(by.ch_stranger.customer, customerVisitor("site-1", "stripe", "cus_2"));
  assert.equal(by.ch_guest.session_id, "");
  assert.equal(by.ch_guest.customer, "");

  // Across runs: the first payment is already stored, the renewal arrives alone.
  const stored = new Map([[hash, { sessionId: "visit-first", userId: "visitor-1" }]]);
  const [renewal] = toRows(site, "stripe", [pay("ch_renew_3", 90, { recurring: true })], RATES, sessions, new Map(), stored);
  assert.equal(renewal.session_id, "visit-first");

  // A checkout that carries its own real visit keeps it; a forged one falls back to the first.
  const [own, forged] = toRows(
    site,
    "stripe",
    [pay("ch_again", 100, { sessionId: "visit-later" }), pay("ch_forged", 101, { sessionId: "nope" })],
    RATES,
    sessions,
    new Map(),
    stored,
  );
  assert.equal(own.session_id, "visit-later");
  assert.equal(forged.session_id, "visit-first");

  // A refund follows its payment, never the customer.
  const [refund] = toRows(
    site,
    "paddle",
    [{ id: "adj_1", kind: "refund", at: day(5), amount: -5, currency: "USD", refs: [], parentId: "txn_gone", customerId: "cus_1" }],
    RATES,
    sessions,
    new Map(),
    new Map([[customerVisitor("site-1", "paddle", "cus_1"), { sessionId: "visit-first", userId: "visitor-1" }]]),
  );
  assert.equal(refund.session_id, "");
});

test("stripe: a chargeback takes the money when opened, winning returns it on the day it came back, an inquiry moves nothing", () => {
  const dispute = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
    id, amount: 4999, currency: "usd", created: T0, status, charge: "ch_1", ...extra,
  });
  const payments = mapStripe(
    [],
    [],
    [],
    [
      dispute("dp_open", "needs_response"),
      dispute("dp_lost", "lost"),
      dispute("dp_won", "won", {
        balance_transactions: [
          { created: T0, amount: -6499, reporting_category: "dispute" },
          { created: T0 + 70 * DAY, amount: 4999, reporting_category: "dispute_reversal" },
        ],
      }),
      dispute("dp_won_bare", "won"), // the list carried no ledger entries
      dispute("dp_inquiry", "warning_needs_response"),
      dispute("dp_closed", "warning_closed"),
      dispute("dp_prevented", "prevented"),
    ],
  );
  assert.deepEqual(
    payments.map((p) => [p.id, p.kind, p.amount, p.parentId, p.at.getTime() / 1000 - T0]),
    [
      ["dp_open", "refund", -49.99, "ch_1", 0],
      ["dp_lost", "refund", -49.99, "ch_1", 0],
      ["dp_won", "refund", -49.99, "ch_1", 0],
      ["dp_won:won", "reversal", 49.99, "ch_1", 70 * DAY],
      ["dp_won_bare", "refund", -49.99, "ch_1", 0],
      ["dp_won_bare:won", "reversal", 49.99, "ch_1", 0],
    ],
  );

  // Stored: both halves land on the charge's visit, and the reversal is positive.
  const rows = toRows(
    { id: "site-1", currency: "USD" },
    "stripe",
    payments,
    RATES,
    new Map(),
    new Map([["ch_1", { sessionId: "visit-a", userId: "visitor-a" }]]),
  );
  const by = Object.fromEntries(rows.map((r) => [r.transaction_id, r]));
  assert.equal(by.dp_won.revenue_amount, "-49.9900");
  assert.equal(by["dp_won:won"].revenue_amount, "49.9900");
  assert.equal(by["dp_won:won"].kind, "reversal");
  assert.equal(by["dp_won:won"].session_id, "visit-a");
});
