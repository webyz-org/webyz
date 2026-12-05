import { test } from "node:test";
import assert from "node:assert/strict";

import { deriveAccess, type SubscriptionSnapshot } from "./access-state.js";

const NOW = new Date("2026-09-06T12:00:00Z");
const day = 86_400_000;

const base = (over: Partial<SubscriptionSnapshot> = {}): SubscriptionSnapshot => ({
  status: "ACTIVE",
  restriction: "NONE",
  trialEndsAt: null,
  graceEndsAt: null,
  providerSubscriptionId: null,
  plan: { isFree: true },
  ...over,
});

test("no subscription row behaves as free so nothing is blocked by accident", () => {
  const a = deriveAccess(null, NOW);
  assert.equal(a.state, "FREE");
  assert.equal(a.ingestAllowed, true);
});

test("active on the free plan is FREE, active with a provider subscription is PAID", () => {
  assert.equal(deriveAccess(base(), NOW).state, "FREE");
  assert.equal(
    deriveAccess(base({ plan: { isFree: false }, providerSubscriptionId: "sub_1" }), NOW).state,
    "PAID",
  );
});

test("a local trial is TRIAL until its end date and exposes the end date", () => {
  const trialEndsAt = new Date(NOW.getTime() + 10 * day);
  const a = deriveAccess(
    base({ status: "TRIALING", trialEndsAt, plan: { isFree: false } }),
    NOW,
  );
  assert.equal(a.state, "TRIAL");
  assert.equal(a.ingestAllowed, true);
  assert.equal(a.until, trialEndsAt);
});

test("a trial past its end date is not blocked before the expiry job runs", () => {
  const a = deriveAccess(
    base({ status: "TRIALING", trialEndsAt: new Date(NOW.getTime() - day), plan: { isFree: false } }),
    NOW,
  );
  assert.equal(a.state, "TRIAL");
  assert.equal(a.ingestAllowed, true);
});

test("past due is GRACE with ingest on and the grace deadline exposed", () => {
  const graceEndsAt = new Date(NOW.getTime() + 14 * day);
  const a = deriveAccess(
    base({ status: "PAST_DUE", graceEndsAt, providerSubscriptionId: "sub_1", plan: { isFree: false } }),
    NOW,
  );
  assert.equal(a.state, "GRACE");
  assert.equal(a.ingestAllowed, true);
  assert.equal(a.dashboardAllowed, true);
  assert.equal(a.reason, "PAYMENT_GRACE");
  assert.equal(a.until, graceEndsAt);
});

test("any restriction wins over status and turns ingest off, dashboards stay on", () => {
  for (const restriction of ["FREE_QUOTA", "SPEND_CAP", "PAYMENT_FAILED", "TRIAL_ENDED"] as const) {
    const a = deriveAccess(base({ restriction, status: "ACTIVE" }), NOW);
    assert.equal(a.state, "RESTRICTED");
    assert.equal(a.ingestAllowed, false);
    assert.equal(a.dashboardAllowed, true);
    assert.equal(a.reason, restriction);
  }
});

test("terminal statuses are ENDED", () => {
  for (const status of ["CANCELED", "INCOMPLETE"] as const) {
    assert.equal(deriveAccess(base({ status }), NOW).state, "ENDED");
  }
});

test("UNPAID restricts ingest for non-payment but does not end the subscription", () => {
  const a = deriveAccess(base({ status: "UNPAID", providerSubscriptionId: "sub_1", plan: { isFree: false } }), NOW);
  assert.equal(a.state, "RESTRICTED");
  assert.equal(a.ingestAllowed, false);
  assert.equal(a.dashboardAllowed, true);
  assert.equal(a.reason, "PAYMENT_FAILED");
});

// ─── No plan (the free plan retired) ─────────────────────────────────────────

const RETIRED = { retired: true, freeRetiredAt: new Date("2026-01-01T00:00:00Z") };
const NOT_RETIRED = { retired: false, freeRetiredAt: new Date("2026-01-01T00:00:00Z") };

test("no plan: ingest is off, the dashboard is readable for 30 days, deletion is at day 60", () => {
  const since = new Date(NOW.getTime() - 10 * day);
  const a = deriveAccess(base({ restriction: "NO_PLAN", restrictedAt: since, createdAt: since }), NOW, RETIRED);
  assert.equal(a.state, "NO_PLAN");
  assert.equal(a.ingestAllowed, false);
  assert.equal(a.dashboardAllowed, true);
  assert.equal(a.readOnlyUntil?.getTime(), since.getTime() + 30 * day);
  assert.equal(a.deleteAt?.getTime(), since.getTime() + 60 * day);
});

test("no plan: the dashboard locks at the end of the read-only period, to the instant", () => {
  const since = new Date(NOW.getTime() - 30 * day);
  const row = base({ restriction: "NO_PLAN", restrictedAt: since, createdAt: since });
  assert.equal(deriveAccess(row, new Date(NOW.getTime() - 1), RETIRED).dashboardAllowed, true);
  assert.equal(deriveAccess(row, NOW, RETIRED).dashboardAllowed, false);
});

test("no plan: a fallback row the writer has not visited yet already stops ingest", () => {
  const createdAt = new Date(NOW.getTime() - 60_000);
  const a = deriveAccess(base({ createdAt }), NOW, RETIRED);
  assert.equal(a.state, "NO_PLAN");
  assert.equal(a.ingestAllowed, false);
  assert.equal(a.dashboardAllowed, true);
  assert.equal(a.readOnlyUntil?.getTime(), NOW.getTime() + 30 * day);
});

test("no plan: an unstamped row's age is not time without a plan, and a stale stamp from another restriction is not the clock", () => {
  const old = new Date(NOW.getTime() - 90 * day);
  // 90 days old, never stamped: still readable, clock starts now.
  const unstamped = deriveAccess(base({ createdAt: old }), NOW, RETIRED);
  assert.equal(unstamped.dashboardAllowed, true);
  assert.equal(unstamped.deleteAt?.getTime(), NOW.getTime() + 60 * day);
  // Paused for quota 50 days ago under the free plan: that stamp is not this clock.
  const quota = deriveAccess(base({ createdAt: old, restriction: "FREE_QUOTA", restrictedAt: new Date(NOW.getTime() - 50 * day) }), NOW, RETIRED);
  assert.equal(quota.state, "NO_PLAN");
  assert.equal(quota.dashboardAllowed, true);
});

test("a NO_PLAN left on a row after the free plan was switched back on means nothing", () => {
  const since = new Date(NOW.getTime() - 40 * day);
  const a = deriveAccess(base({ restriction: "NO_PLAN", restrictedAt: since, createdAt: since }), NOW, NOT_RETIRED);
  assert.equal(a.state, "FREE");
  assert.equal(a.ingestAllowed, true);
  assert.equal(a.dashboardAllowed, true);
});

test("a legacy free row, from before the retirement date, keeps collecting until it is moved to a trial", () => {
  const a = deriveAccess(base({ createdAt: new Date("2025-08-01T00:00:00Z") }), NOW, RETIRED);
  assert.equal(a.state, "FREE");
  assert.equal(a.ingestAllowed, true);
});

test("with the free plan on, a free row is FREE whenever it was created", () => {
  const a = deriveAccess(base({ createdAt: new Date(NOW.getTime() - 60_000) }), NOW, NOT_RETIRED);
  assert.equal(a.state, "FREE");
  assert.equal(a.ingestAllowed, true);
  assert.equal(a.readOnlyUntil, null);
});

test("no plan never applies to a trial or a paid row", () => {
  const createdAt = new Date(NOW.getTime() - 60_000);
  assert.equal(deriveAccess(base({ createdAt, status: "TRIALING", trialEndsAt: new Date(NOW.getTime() + day), plan: { isFree: false } }), NOW, RETIRED).state, "TRIAL");
  assert.equal(deriveAccess(base({ createdAt, plan: { isFree: false }, providerSubscriptionId: "sub_1" }), NOW, RETIRED).state, "PAID");
});
