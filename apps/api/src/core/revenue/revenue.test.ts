import { test } from "node:test";
import assert from "node:assert/strict";

import type { TrackingPayload } from "../../ingest/types.js";
import { normalizeMeta } from "../../ingest/helpers/meta.js";
import { parseRevenue, normalizeCurrency, REVENUE_KEYS } from "./parse.js";
import { resolveRevenue } from "./resolve.js";
import { convert, multipliersTo, SEED_RATES, type RateTable } from "./rates.js";
import { parseRates } from "./rates-updater.js";
import { claimOrder, orderKey, ORDER_TTL_SECONDS } from "./order-dedup.js";
import { percentChange, summarize } from "./summary.service.js";

const event = (props: Record<string, unknown>): TrackingPayload =>
  ({ t: "event", sid: "site", ts: 0, name: "Purchase", ...props }) as TrackingPayload;

const RATES: RateTable = { date: "2026-12-07", rates: { EUR: 1, USD: 1.1, INR: 100, JPY: 170 } };

test("an amount is read as a number or a plain decimal string, in main units", () => {
  assert.deepEqual(parseRevenue(event({ revenue: 49.99, currency: "USD", order_id: "A-1" })), {
    amount: 49.99,
    currency: "USD",
    orderId: "A-1",
  });
  // The pixel fallback and data attributes deliver strings.
  assert.equal(parseRevenue(event({ revenue: "100" }))?.amount, 100);
  assert.equal(parseRevenue(event({ revenue: " 19.5 " }))?.amount, 19.5);
  assert.equal(parseRevenue(event({ revenue: 0.123456 }))?.amount, 0.1235, "kept to four decimals");
});

test("a refund is a negative amount", () => {
  assert.equal(parseRevenue(event({ revenue: -10 }))?.amount, -10);
  assert.equal(parseRevenue(event({ revenue: "-10.50" }))?.amount, -10.5);
});

test("what cannot be read as money is not revenue", () => {
  for (const revenue of ["12abc", "1e3", "49,99", "$49", "", null, undefined, true, 0, "0", NaN, Infinity, 1e12, "9999999999999999"]) {
    assert.equal(parseRevenue(event({ revenue })), null, String(revenue));
  }
});

test("only custom events carry revenue", () => {
  assert.equal(parseRevenue({ ...event({ revenue: 5 }), t: "pageview" }), null);
  assert.equal(parseRevenue({ ...event({ revenue: 5 }), t: "engagement" }), null);
});

test("a currency is an ISO 4217 code in any case; an unknown one refuses the whole amount", () => {
  assert.equal(normalizeCurrency(" eur "), "EUR");
  assert.equal(normalizeCurrency("USDD"), null);
  assert.equal(normalizeCurrency(840), null);
  assert.equal(parseRevenue(event({ revenue: 5, currency: "inr" }))?.currency, "INR");
  // Never a silent USD: the amount is refused and stays a visible property.
  assert.equal(parseRevenue(event({ revenue: 5, currency: "USDD" })), null);
  assert.equal(parseRevenue(event({ revenue: 5 }))?.currency, null, "no currency means the site's");
});

test("an order id is trimmed, capped and may be a number", () => {
  assert.equal(parseRevenue(event({ revenue: 5, order_id: 1001 }))?.orderId, "1001");
  assert.equal(parseRevenue(event({ revenue: 5, order_id: "  A-1 " }))?.orderId, "A-1");
  assert.equal(parseRevenue(event({ revenue: 5, order_id: "x".repeat(300) }))?.orderId.length, 100);
  assert.equal(parseRevenue(event({ revenue: 5 }))?.orderId, "");
});

test("read revenue leaves the properties; unreadable revenue stays in them", () => {
  const good = event({ revenue: 5, currency: "USD", order_id: "A-1", plan: "pro" });
  assert.deepEqual(normalizeMeta(good, parseRevenue(good) ? REVENUE_KEYS : []), { keys: ["plan"], values: ["pro"] });
  const bad = event({ revenue: "12abc", currency: "USD", plan: "pro" });
  assert.deepEqual(normalizeMeta(bad, parseRevenue(bad) ? REVENUE_KEYS : []), {
    keys: ["revenue", "currency", "plan"],
    values: ["12abc", "USD", "pro"],
  });
});

test("conversion goes through the euro and rounds to four decimals", () => {
  assert.equal(convert(RATES, 100, "EUR", "USD"), 110);
  assert.equal(convert(RATES, 110, "USD", "EUR"), 100);
  assert.equal(convert(RATES, 11, "USD", "INR"), 1000);
  assert.equal(convert(RATES, 5, "USD", "USD"), 5);
  assert.equal(convert(RATES, 5, "AED", "USD"), null);
  assert.equal(convert(RATES, 5, "USD", "AED"), null);
  assert.equal(convert(RATES, -110, "USD", "EUR"), -100, "refunds convert like sales");
});

test("an event is stored in the site's currency when a rate exists, with what was sent beside it", () => {
  assert.deepEqual(resolveRevenue({ amount: 100, currency: "EUR", orderId: "A" }, "USD", RATES), {
    sourceAmount: 100,
    sourceCurrency: "EUR",
    amount: 110,
    currency: "USD",
    orderId: "A",
  });
  // No currency on the event: the site's, no conversion.
  assert.deepEqual(resolveRevenue({ amount: 20, currency: null, orderId: "" }, "INR", RATES), {
    sourceAmount: 20,
    sourceCurrency: "INR",
    amount: 20,
    currency: "INR",
    orderId: "",
  });
});

test("without a rate the amount is kept in its own currency, never counted 1:1", () => {
  const stored = resolveRevenue({ amount: 20, currency: "AED", orderId: "" }, "USD", RATES);
  assert.equal(stored?.currency, "AED");
  assert.equal(stored?.amount, 20);
});

test("with the site unreadable an explicit currency is kept and a missing one drops the amount", () => {
  assert.equal(resolveRevenue({ amount: 20, currency: "EUR", orderId: "" }, undefined, RATES)?.currency, "EUR");
  assert.equal(resolveRevenue({ amount: 20, currency: null, orderId: "" }, undefined, RATES), null);
});

test("read multipliers put the target first at 1 and cover every known currency", () => {
  const { codes, factors } = multipliersTo(RATES, "USD");
  assert.equal(codes[0], "USD");
  assert.equal(factors[0], 1);
  assert.equal(codes.length, 4);
  assert.ok(Math.abs(factors[codes.indexOf("EUR")] - 1.1) < 1e-9);
  assert.ok(Math.abs(factors[codes.indexOf("INR")] - 0.011) < 1e-9);
  // A site in a currency without a rate still sums its own amounts.
  assert.deepEqual(multipliersTo(RATES, "AED"), { codes: ["AED"], factors: [1] });
});

test("the built-in table is the euro reference shape", () => {
  assert.equal(SEED_RATES.rates.EUR, 1);
  assert.ok(Object.keys(SEED_RATES.rates).length >= 30);
  for (const rate of Object.values(SEED_RATES.rates)) assert.ok(rate > 0);
});

test("the ECB file and JSON rate services both parse to rates per euro", () => {
  const ecb = parseRates(
    `<?xml version="1.0"?><gesmes:Envelope><Cube><Cube time='2026-12-07'><Cube currency='USD' rate='1.0865'/><Cube currency='JPY' rate='174.31'/><Cube currency='ZZZ' rate='2'/></Cube></Cube></gesmes:Envelope>`,
  );
  assert.deepEqual(ecb, { date: "2026-12-07", rates: { EUR: 1, USD: 1.0865, JPY: 174.31 } });

  const json = parseRates(JSON.stringify({ base: "USD", date: "2026-12-07", rates: { EUR: 0.5, AED: 3.6725, BAD: "x" } }));
  assert.equal(json?.date, "2026-12-07");
  assert.equal(json?.rates.EUR, 1);
  assert.equal(json?.rates.USD, 2);
  assert.ok(Math.abs((json?.rates.AED ?? 0) - 7.345) < 1e-9);
  assert.equal("BAD" in (json?.rates ?? {}), false);

  assert.equal(parseRates("<html>Service unavailable</html>")?.rates.USD, undefined);
  assert.equal(parseRates("not json"), null);
  assert.equal(parseRates(JSON.stringify({ base: "USD", rates: { GBP: 0.8 } })), null, "no euro to re-express in");
});

test("an order is accepted once, and Redis being down never loses a sale", async () => {
  const store = new Map<string, string>();
  const calls: unknown[][] = [];
  const redis = {
    set: async (...args: unknown[]) => {
      calls.push(args);
      const key = String(args[0]);
      if (store.has(key)) return null;
      store.set(key, "1");
      return "OK";
    },
  } as never;
  assert.equal(await claimOrder(redis, "site", "A-1"), true);
  assert.equal(await claimOrder(redis, "site", "A-1"), false);
  assert.equal(await claimOrder(redis, "other-site", "A-1"), true, "orders are per site");
  assert.deepEqual(calls[0], [orderKey("site", "A-1"), "1", "EX", ORDER_TTL_SECONDS, "NX"]);

  const down = { set: async () => { throw new Error("down"); } } as never;
  assert.equal(await claimOrder(down, "site", "A-2"), true);
  assert.equal(await claimOrder(undefined, "site", "A-2"), true);
  assert.equal(await claimOrder(redis, "site", ""), true, "no order id, no dedup");
});

test("the summary: average over paid orders, revenue per visitor, change against the window before", () => {
  const scope = { currency: "USD", codes: ["USD"], factors: [1] };
  const summary = summarize(
    scope,
    { revenue: 148.64, orders: 2, gross: 158.64, refunds: 10, buyers: 1, unconverted: 1, unattributed: 20 },
    { revenue: 100, orders: 4, gross: 100, refunds: 0, buyers: 4, unconverted: 0, unattributed: 0 },
    { current: 4, previous: 0 },
  );
  assert.equal(summary.revenue, 148.64);
  assert.equal(summary.average_order, 79.32, "158.64 / 2: a refund does not shrink the average order");
  assert.equal(summary.per_visitor, 37.16);
  assert.equal(summary.previous.average_order, 25);
  assert.equal(summary.previous.per_visitor, 0, "no visitors, no division");
  assert.equal(summary.change, 49);
  assert.equal(summary.unconverted, 1);
  assert.equal(summary.unattributed, 20);

  assert.equal(percentChange(0, 0), 0);
  assert.equal(percentChange(50, 0), 100);
  assert.equal(percentChange(50, 100), -50);
});
