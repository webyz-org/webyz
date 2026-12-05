import assert from "node:assert/strict";
import { test } from "node:test";

import { BILLING_CONFIG, PLAN_CATALOG, getPlanDefinition, planRowFromCatalog, validateCatalog } from "../catalog/index.js";
import { isFullyRefunded, lifetimeOffer } from "./lifetime.js";

const TIERS = BILLING_CONFIG.lifetime.tiers.map((t, i) => ({ tier: i + 1, ...t }));

test("the approved offer: 4 tiers of 25 seats at 59, 79, 99 and 129 dollars, 100 seats worth 9,150 dollars", () => {
  assert.deepEqual(TIERS.map((t) => [t.seats, t.priceCents]), [[25, 5_900], [25, 7_900], [25, 9_900], [25, 12_900]]);
  const offer = lifetimeOffer(TIERS, 0);
  assert.equal(offer.totalSeats, 100);
  assert.equal(TIERS.reduce((sum, t) => sum + t.seats * t.priceCents, 0), 915_000);
});

test("seats sell in tier order and the price steps at each boundary", () => {
  assert.deepEqual(lifetimeOffer(TIERS, 0).current, { tier: 1, priceCents: 5_900, seatsLeftInTier: 25 });
  assert.deepEqual(lifetimeOffer(TIERS, 24).current, { tier: 1, priceCents: 5_900, seatsLeftInTier: 1 });
  assert.deepEqual(lifetimeOffer(TIERS, 25).current, { tier: 2, priceCents: 7_900, seatsLeftInTier: 25 });
  assert.deepEqual(lifetimeOffer(TIERS, 74).current, { tier: 3, priceCents: 9_900, seatsLeftInTier: 1 });
  assert.deepEqual(lifetimeOffer(TIERS, 99).current, { tier: 4, priceCents: 12_900, seatsLeftInTier: 1 });
});

test("sold out at the last seat, and an oversold count never goes negative", () => {
  const full = lifetimeOffer(TIERS, 100);
  assert.equal(full.current, null);
  assert.equal(full.seatsLeft, 0);
  const over = lifetimeOffer(TIERS, 103);
  assert.equal(over.current, null);
  assert.equal(over.seatsLeft, 0);
  assert.equal(over.seatsTaken, 100);
  assert.ok(over.tiers.every((t) => t.seatsLeft === 0));
});

test("a refund gives the seat back, reopening the cheaper tier", () => {
  assert.equal(lifetimeOffer(TIERS, 26).current?.tier, 2);
  assert.deepEqual(lifetimeOffer(TIERS, 24).current, { tier: 1, priceCents: 5_900, seatsLeftInTier: 1 });
});

test("the per-tier breakdown adds up to what is left", () => {
  const offer = lifetimeOffer(TIERS, 30);
  assert.deepEqual(offer.tiers.map((t) => t.seatsLeft), [0, 20, 25, 25]);
  assert.equal(offer.tiers.reduce((sum, t) => sum + t.seatsLeft, 0), offer.seatsLeft);
});

test("tiers with no seats are skipped and order follows the tier number", () => {
  const offer = lifetimeOffer([{ tier: 2, seats: 1, priceCents: 200 }, { tier: 1, seats: 0, priceCents: 100 }, { tier: 3, seats: 1, priceCents: 300 }], 1);
  assert.deepEqual(offer.current, { tier: 3, priceCents: 300, seatsLeftInTier: 1 });
  assert.equal(lifetimeOffer([], 0).current, null);
});

test("only a full refund or a chargeback ends a purchase", () => {
  assert.equal(isFullyRefunded(5_900, { refundedCents: 0, chargedBack: false }), false);
  assert.equal(isFullyRefunded(5_900, { refundedCents: 1_000, chargedBack: false }), false);
  assert.equal(isFullyRefunded(5_900, { refundedCents: 5_900, chargedBack: false }), true);
  assert.equal(isFullyRefunded(5_900, { refundedCents: 6_962, chargedBack: false }), true);
  assert.equal(isFullyRefunded(5_900, { refundedCents: 0, chargedBack: true }), true);
  // A transaction that cost nothing (a 100% discount) is not "refunded" by a zero refund.
  assert.equal(isFullyRefunded(0, { refundedCents: 0, chargedBack: false }), false);
});

test("the Founder plan: approved limits, every feature, hard limit, neither free nor in the public grid", () => {
  const founder = getPlanDefinition(BILLING_CONFIG.lifetime.planCode);
  const e = founder.entitlements;
  assert.deepEqual(
    [e.events_per_period, e.sites, e.team_members, e.retention_days, e.uptime_monitors],
    [500_000, 10, 5, 730, 20],
  );
  assert.ok(Object.values(e).every((v) => v !== false), "every feature is on");
  assert.equal(founder.overagePricePer1k, null);
  const row = planRowFromCatalog(founder, PLAN_CATALOG.indexOf(founder));
  assert.equal(row.isFree, false);
  assert.equal(row.isPublic, false);
  assert.deepEqual(validateCatalog(), []);
});
