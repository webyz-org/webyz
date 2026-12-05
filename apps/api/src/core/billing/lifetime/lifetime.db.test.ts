/**
 * The lifetime purchase against real Postgres and the fake provider: the seat
 * hold, the grant on payment, the revoke on refund, and the fallback that puts
 * a holder back on the plan. Run with RUN_DB_TESTS=1. Emails go through the
 * console transport.
 *
 * Seats are counted across the whole table, so every assertion about the
 * counter is relative to what the database already held.
 */
import "dotenv/config";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../../generated/prisma/client.js";
import type { AppContext } from "../../../lib/context.js";
import { BILLING_CONFIG } from "../catalog/billing.config.js";
import { PLAN_CATALOG, planRowFromCatalog } from "../catalog/index.js";
import { getEntitlements } from "../entitlements/entitlement.service.js";
import { setNoPlanPolicyForTests } from "../no-plan/no-plan.js";
import { FakeBillingProvider } from "../provider/fake.provider.js";
import { handlePaddleEvent } from "../provider/paddle.webhooks.js";
import { setBillingProvider } from "../provider/index.js";
import { endSubscription, syncSubscription } from "../subscription/lifecycle.service.js";
import { previewCancellation } from "../subscription/plan-change.service.js";
import { expireTrials, startSubscriptionForNewUser } from "../trial/trial.service.js";
import {
  getLifetimeOffer,
  grantLifetimeForTransaction,
  holdsLifetime,
  revokeLifetimeIfRefunded,
  startLifetimeCheckout,
} from "./lifetime.service.js";

const RUN = process.env.RUN_DB_TESTS === "1" && Boolean(process.env.DATABASE_URL);
const skip = RUN ? false : "set RUN_DB_TESTS=1 with DATABASE_URL to run";

const DAY = 86_400_000;
const NOW = new Date();
const at = (days: number) => new Date(NOW.getTime() + days * DAY);
const noRedis = { get: async () => null, setex: async () => "OK", del: async () => 1 } as unknown as Redis;

let prisma: PrismaClient;
let ctx: AppContext;
let fake: FakeBillingProvider;
const marker = `lifetime-${randomUUID()}`;
const userIds: string[] = [];
const PRICE = (tier: number) => `pri_${marker}_t${tier}`;
const GROWTH_M = `pri_${marker}_growth_m`;
let savedTiers: { tier: number; seats: number; priceCents: number; providerPriceId: string | null }[] = [];
let savedGrowth: { m: string | null; y: string | null } = { m: null, y: null };
let founderId = "";
let growthId = "";
const TIER1 = BILLING_CONFIG.lifetime.tiers[0];

const newUser = async (label: string, opts: { trial?: boolean } = { trial: true }) => {
  const user = await prisma.user.create({
    data: { name: `${marker} ${label}`, email: `${marker}-${label}@example.test`, provider: "email", emailVerifiedAt: at(-100) },
  });
  userIds.push(user.id);
  if (opts.trial !== false) await startSubscriptionForNewUser(ctx, user.id, NOW);
  const customerId = await customerFor(user);
  return { ...user, customerId };
};
/** The fake numbers customers from 1 in every test; the column is unique, so ids are made here. */
const customerFor = async (user: { id: string; email: string }) => {
  const customerId = `ctm_${randomUUID()}`;
  fake.customers.set(customerId, { email: user.email, userId: user.id });
  await prisma.user.update({ where: { id: user.id }, data: { providerCustomerId: customerId } });
  return customerId;
};
const liveRows = (userId: string) =>
  prisma.subscription.findMany({
    where: { userId, status: { in: ["ACTIVE", "TRIALING", "PAST_DUE", "UNPAID"] } },
    include: { plan: true },
    orderBy: { createdAt: "desc" },
  });
const purchases = (userId: string) => prisma.lifetimePurchase.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });
const kinds = async (userId: string) =>
  (await prisma.billingNotification.findMany({ where: { subscription: { userId } }, orderBy: { sentAt: "asc" } })).map((n) => n.kind);
const offer = async () => (await getLifetimeOffer(ctx, { billingEnabled: true }, NOW))!;
/** The customer pays the tier 1 price in the overlay. */
const pay = (customerId: string, metadata: Record<string, string> = {}, tier = 1) =>
  fake.completeOneTimePurchase({
    customerId,
    priceId: PRICE(tier),
    amountCents: BILLING_CONFIG.lifetime.tiers[tier - 1].priceCents,
    metadata,
  });
/** Checkout then payment, as a browser would do it. */
const buy = async (user: { id: string; customerId: string }) => {
  const handle = await startLifetimeCheckout(ctx, fake, user.id, NOW);
  assert.equal(handle.kind, "overlay");
  const txn = pay(user.customerId, handle.kind === "overlay" ? handle.customData : {});
  assert.equal(await grantLifetimeForTransaction(ctx, txn, NOW), "granted");
  return txn;
};

before(async () => {
  if (!RUN) return;
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
  ctx = { prisma, redis: noRedis, clickhouse: {} as never };
  // One provider for the whole file: a fresh one per test would number its
  // transactions from 1 again, and a transaction id identifies a purchase.
  fake = new FakeBillingProvider({ now: () => NOW });
  fake.registerPrice(GROWTH_M, "month");
  for (const code of ["free", "growth", "founder"] as const) {
    const def = PLAN_CATALOG.find((p) => p.code === code)!;
    await prisma.plan.upsert({ where: { code }, update: {}, create: planRowFromCatalog(def, PLAN_CATALOG.indexOf(def)) });
  }
  founderId = (await prisma.plan.findUniqueOrThrow({ where: { code: "founder" } })).id;
  const growth = await prisma.plan.findUniqueOrThrow({ where: { code: "growth" } });
  growthId = growth.id;
  savedGrowth = { m: growth.providerPriceMonthlyId, y: growth.providerPriceYearlyId };
  savedTiers = await prisma.lifetimeTier.findMany();
  for (const [i, t] of BILLING_CONFIG.lifetime.tiers.entries()) {
    const data = { seats: t.seats, priceCents: t.priceCents, providerPriceId: PRICE(i + 1) };
    await prisma.lifetimeTier.upsert({ where: { tier: i + 1 }, update: data, create: { tier: i + 1, ...data } });
  }
});

beforeEach(() => {
  if (!RUN) return;
  setBillingProvider(fake);
  setNoPlanPolicyForTests({ retired: false, freeRetiredAt: new Date("2020-01-01T00:00:00Z") });
});

after(async () => {
  setNoPlanPolicyForTests(null);
  setBillingProvider(null);
  if (!RUN) return;
  await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => {});
  for (const t of savedTiers) {
    await prisma.lifetimeTier.update({ where: { tier: t.tier }, data: { seats: t.seats, priceCents: t.priceCents, providerPriceId: t.providerPriceId } });
  }
  await prisma.plan.update({ where: { id: growthId }, data: { providerPriceMonthlyId: savedGrowth.m, providerPriceYearlyId: savedGrowth.y } });
  await prisma.$disconnect();
});

test("checkout holds one seat at the current tier's price, and asking again reuses the hold", { skip }, async () => {
  const user = await newUser("hold");
  const before = await offer();
  assert.ok(before.current && before.purchasable);

  const handle = await startLifetimeCheckout(ctx, fake, user.id, NOW);
  assert.equal(handle.kind, "overlay");
  if (handle.kind !== "overlay") return;
  assert.equal(handle.priceId, PRICE(before.current.tier));
  assert.equal(handle.customerId, user.customerId);
  assert.equal(handle.customData.purchase, "lifetime");
  assert.equal(handle.lifetime.priceCents, before.current.priceCents);

  const [held] = await purchases(user.id);
  assert.equal(held.status, "PENDING");
  assert.equal(held.id, handle.customData.purchaseId);
  assert.equal(held.expiresAt.getTime(), NOW.getTime() + BILLING_CONFIG.lifetime.reservationMinutes * 60_000);
  assert.equal((await offer()).seatsTaken, before.seatsTaken + 1);

  const later = new Date(NOW.getTime() + 20 * 60_000);
  const again = await startLifetimeCheckout(ctx, fake, user.id, later);
  assert.equal(again.kind === "overlay" && again.customData.purchaseId, held.id);
  // Reopening the form restarts the clock, so the hold cannot lapse mid-payment.
  assert.equal((await purchases(user.id))[0].expiresAt.getTime(), later.getTime() + BILLING_CONFIG.lifetime.reservationMinutes * 60_000);
  assert.equal((await purchases(user.id)).length, 1);
  assert.equal((await offer()).seatsTaken, before.seatsTaken + 1);

  // Nothing is granted by opening a checkout.
  assert.equal(await holdsLifetime(ctx, user.id), false);
  assert.equal((await liveRows(user.id))[0].status, "TRIALING");
});

test("a hold that was never paid stops counting when it expires", { skip }, async () => {
  const user = await newUser("lapse");
  const before = await offer();
  await startLifetimeCheckout(ctx, fake, user.id, NOW);
  assert.equal((await offer()).seatsTaken, before.seatsTaken + 1);
  const later = new Date(NOW.getTime() + (BILLING_CONFIG.lifetime.reservationMinutes + 1) * 60_000);
  // This hold has lapsed by then; whatever else is taken is other accounts'.
  const others = await prisma.lifetimePurchase.count({
    where: { userId: { not: user.id }, OR: [{ status: "PAID" }, { status: "PENDING", expiresAt: { gt: later } }] },
  });
  assert.equal((await getLifetimeOffer(ctx, { billingEnabled: true }, later))!.seatsTaken, others);
  // A new checkout after the lapse takes a fresh hold.
  await startLifetimeCheckout(ctx, fake, user.id, later);
  assert.equal((await purchases(user.id)).length, 2);
});

test("payment grants the plan: purchase PAID, trial retired, a local Founder row, every entitlement, one email", { skip }, async () => {
  const user = await newUser("grant");
  const site = await prisma.website.create({ data: { name: "s", domain: `${marker}-grant.example.test`, userId: user.id } });
  const txn = await buy(user);

  const [purchase] = await purchases(user.id);
  assert.equal(purchase.status, "PAID");
  assert.equal(purchase.providerTransactionId, txn.id);
  assert.equal(purchase.tier, 1);
  assert.equal(purchase.priceCents, TIER1.priceCents);
  assert.equal(await holdsLifetime(ctx, user.id), true);

  const rows = await liveRows(user.id);
  assert.equal(rows.length, 1, "exactly one live row");
  assert.equal(rows[0].plan.code, "founder");
  assert.equal(rows[0].status, "ACTIVE");
  assert.equal(rows[0].providerSubscriptionId, null);
  assert.equal(rows[0].restriction, "NONE");
  assert.ok(rows[0].currentPeriodEnd && rows[0].currentPeriodEnd > NOW);
  assert.equal(await prisma.subscription.count({ where: { userId: user.id, status: "CANCELED" } }), 1, "the trial row is retired");

  const ents = await getEntitlements(ctx, user.id);
  assert.equal(ents.planCode, "founder");
  assert.equal(ents.entitlements.events_per_period, 500_000);
  assert.equal(ents.entitlements.api_access, true);
  assert.equal((await prisma.website.findUniqueOrThrow({ where: { id: site.id } })).isBlocked, false);
  assert.deepEqual((await kinds(user.id)).filter((k) => k.startsWith("lifetime")), ["lifetime_granted"]);
});

test("a redelivered payment grants nothing twice", { skip }, async () => {
  const user = await newUser("twice");
  const txn = await buy(user);
  assert.equal(await grantLifetimeForTransaction(ctx, txn, NOW), "already_granted");
  assert.equal(await grantLifetimeForTransaction(ctx, txn, at(1)), "already_granted");
  assert.equal((await purchases(user.id)).length, 1);
  assert.equal((await liveRows(user.id)).length, 1);
  assert.equal((await kinds(user.id)).filter((k) => k === "lifetime_granted").length, 1);
});

test("what is not a paid lifetime transaction grants nothing", { skip }, async () => {
  const user = await newUser("nothing");
  const unpaid = fake.completeOneTimePurchase({ customerId: user.customerId, priceId: PRICE(1), amountCents: TIER1.priceCents, status: "billed" });
  assert.equal(await grantLifetimeForTransaction(ctx, unpaid, NOW), "not_paid");
  const otherPrice = fake.completeOneTimePurchase({ customerId: user.customerId, priceId: "pri_something_else", amountCents: 100 });
  assert.equal(await grantLifetimeForTransaction(ctx, otherPrice, NOW), "not_lifetime");
  const onSubscription = { ...pay(user.customerId), providerSubscriptionId: "sub_x" };
  assert.equal(await grantLifetimeForTransaction(ctx, onSubscription, NOW), "not_lifetime");
  assert.equal((await purchases(user.id)).length, 0);
  assert.equal((await liveRows(user.id))[0].status, "TRIALING");
});

test("the provider's customer decides whose purchase it is, not the checkout's custom data", { skip }, async () => {
  const payer = await newUser("payer");
  const named = await newUser("named");
  const txn = pay(payer.customerId, { userId: named.id, purchase: "lifetime" });
  assert.equal(await grantLifetimeForTransaction(ctx, txn, NOW), "granted");
  assert.equal(await holdsLifetime(ctx, payer.id), true);
  assert.equal(await holdsLifetime(ctx, named.id), false);
});

test("a payment with no hold is honoured only while a seat is on offer at that price or less", { skip }, async () => {
  // Paying more than the current tier (tier 2's price while tier 1 is open) is fine.
  const generous = await newUser("nohold-hi");
  assert.equal((await offer()).current?.tier, 1);
  assert.equal(await grantLifetimeForTransaction(ctx, pay(generous.customerId, {}, 2), NOW), "granted");
  assert.equal((await purchases(generous.id))[0].tier, 2);

  // Tier 1 sold out: its price id still works at the provider, but a payment
  // on it buys nothing. No purchase, no plan, a refund to make.
  const cheap = await newUser("nohold-lo");
  const taken = (await offer()).seatsTaken;
  await prisma.lifetimeTier.update({ where: { tier: 1 }, data: { seats: taken } });
  try {
    assert.equal((await offer()).current?.tier, 2);
    assert.equal(await grantLifetimeForTransaction(ctx, pay(cheap.customerId, {}, 1), NOW), "rejected_refund_due");
    assert.equal((await purchases(cheap.id)).length, 0);
    assert.equal((await liveRows(cheap.id))[0].status, "TRIALING");

    // Every seat sold: the same, whatever tier is paid.
    for (const tier of [2, 3, 4]) await prisma.lifetimeTier.update({ where: { tier }, data: { seats: 0 } });
    assert.equal(await grantLifetimeForTransaction(ctx, pay(cheap.customerId, {}, 4), NOW), "rejected_refund_due");
    assert.equal(await holdsLifetime(ctx, cheap.id), false);
  } finally {
    for (const [i, t] of BILLING_CONFIG.lifetime.tiers.entries()) await prisma.lifetimeTier.update({ where: { tier: i + 1 }, data: { seats: t.seats } });
  }
});

test("a hold keeps its seat and price through the payment grace, and not beyond it", { skip }, async () => {
  const inGrace = await newUser("grace");
  const late = await newUser("toolate");
  const h1 = await startLifetimeCheckout(ctx, fake, inGrace.id, NOW);
  const h2 = await startLifetimeCheckout(ctx, fake, late.id, NOW);
  const data = (h: typeof h1) => (h.kind === "overlay" ? h.customData : {});
  const holdMs = BILLING_CONFIG.lifetime.reservationMinutes * 60_000;
  const graceMs = BILLING_CONFIG.lifetime.paymentGraceMinutes * 60_000;
  const taken = (await offer()).seatsTaken;
  // Tier 1 is exactly full with these two holds counted: nothing else at 59.
  await prisma.lifetimeTier.update({ where: { tier: 1 }, data: { seats: taken } });
  try {
    const paidInGrace = { ...pay(inGrace.customerId, data(h1)), paidAt: new Date(NOW.getTime() + holdMs + graceMs - 60_000) };
    assert.equal(await grantLifetimeForTransaction(ctx, paidInGrace, new Date(NOW.getTime() + holdMs + graceMs)), "granted");
    assert.equal((await purchases(inGrace.id))[0].priceCents, TIER1.priceCents);

    // Past the grace the hold is gone; tier 1 has no seat left once the paid one is counted.
    const afterGrace = new Date(NOW.getTime() + holdMs + graceMs + 60_000);
    await prisma.lifetimeTier.update({ where: { tier: 1 }, data: { seats: await prisma.lifetimePurchase.count({ where: { status: "PAID" } }) } });
    const paidLate = { ...pay(late.customerId, data(h2)), paidAt: afterGrace };
    assert.equal(await grantLifetimeForTransaction(ctx, paidLate, afterGrace), "rejected_refund_due");
    assert.equal(await holdsLifetime(ctx, late.id), false);
  } finally {
    await prisma.lifetimeTier.update({ where: { tier: 1 }, data: { seats: TIER1.seats } });
  }
});

test("a second payment from an owner takes no second seat and is flagged for refund", { skip }, async () => {
  const user = await newUser("double");
  await buy(user);
  const taken = (await offer()).seatsTaken;
  assert.equal(await grantLifetimeForTransaction(ctx, pay(user.customerId), NOW), "rejected_refund_due");
  assert.equal((await purchases(user.id)).filter((p) => p.status === "PAID").length, 1);
  assert.equal((await offer()).seatsTaken, taken);
});

test("a payment first seen after it was refunded grants nothing", { skip }, async () => {
  const user = await newUser("seenlate");
  const txn = pay(user.customerId);
  fake.refund(txn.id, TIER1.priceCents);
  assert.equal(await grantLifetimeForTransaction(ctx, txn, NOW, fake), "refunded");
  assert.equal((await purchases(user.id)).length, 0);
  assert.equal((await liveRows(user.id))[0].status, "TRIALING");
});

test("a paid lifetime checkout on a price no tier carries fails loudly", { skip }, async () => {
  const user = await newUser("orphanprice");
  const txn = fake.completeOneTimePurchase({ customerId: user.customerId, priceId: "pri_archived", amountCents: 5_900, metadata: { purchase: "lifetime" } });
  await assert.rejects(grantLifetimeForTransaction(ctx, txn, NOW), /no tier carries/);
});

test("a revoke that died after ending the purchase is finished by the redelivery", { skip }, async () => {
  const user = await newUser("crash");
  const txn = await buy(user);
  fake.refund(txn.id, TIER1.priceCents);
  // The state a crash between the transaction and the settle would leave.
  await prisma.lifetimePurchase.updateMany({ where: { userId: user.id }, data: { status: "REFUNDED", refundedAt: NOW } });
  assert.equal((await liveRows(user.id))[0].plan.code, "founder", "the orphan row a crash would leave");
  assert.equal(await revokeLifetimeIfRefunded(ctx, fake, txn.id, NOW), "already_revoked");
  const rows = await liveRows(user.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].plan.code, "free", "no lifetime row outlives its purchase");
});

test("a chargeback that is reversed brings the purchase and the plan back", { skip }, async () => {
  const user = await newUser("reversed");
  const txn = await buy(user);
  fake.chargeback(txn.id);
  assert.equal(await revokeLifetimeIfRefunded(ctx, fake, txn.id, NOW), "revoked");
  assert.equal((await liveRows(user.id))[0].plan.code, "free");

  fake.refunds.set(txn.id, { refundedCents: 0, chargedBack: false });
  assert.equal(await revokeLifetimeIfRefunded(ctx, fake, txn.id, NOW), "restored");
  assert.equal(await holdsLifetime(ctx, user.id), true);
  const rows = await liveRows(user.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].plan.code, "founder");
  assert.equal(await revokeLifetimeIfRefunded(ctx, fake, txn.id, NOW), "not_refunded");
  // A refund, unlike a chargeback, is never undone by a later event.
  const other = await newUser("refund-final");
  const t2 = await buy(other);
  fake.refund(t2.id, TIER1.priceCents);
  assert.equal(await revokeLifetimeIfRefunded(ctx, fake, t2.id, NOW), "revoked");
  assert.equal(await revokeLifetimeIfRefunded(ctx, fake, t2.id, NOW), "already_revoked");
});

test("an owner is never a trial candidate, even after a refund", { skip }, async () => {
  const user = await newUser("notrial", { trial: false });
  assert.equal(await grantLifetimeForTransaction(ctx, pay(user.customerId), NOW), "granted");
  await startSubscriptionForNewUser(ctx, user.id, NOW);
  const rows = await liveRows(user.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].plan.code, "founder");
});

test("a paid transaction that matches no account fails loudly instead of taking the money silently", { skip }, async () => {
  const txn = pay("ctm_nobody");
  await assert.rejects(grantLifetimeForTransaction(ctx, txn, NOW), /matches no account/);
});

test("with the free plan retired, buying from the no-plan state resumes collection", { skip }, async () => {
  setNoPlanPolicyForTests({ retired: true, freeRetiredAt: new Date("2020-01-01T00:00:00Z") });
  const user = await prisma.user.create({
    data: { name: `${marker} noplan`, email: `${marker}-noplan@example.test`, provider: "email", emailVerifiedAt: at(-100) },
  });
  userIds.push(user.id);
  await startSubscriptionForNewUser(ctx, user.id, at(-40));
  const site = await prisma.website.create({ data: { name: "s", domain: `${marker}-noplan.example.test`, userId: user.id } });
  await expireTrials(ctx, NOW, { userIds: [user.id] });
  assert.equal((await liveRows(user.id))[0].restriction, "NO_PLAN");
  assert.equal((await prisma.website.findUniqueOrThrow({ where: { id: site.id } })).isBlocked, true);

  await buy({ id: user.id, customerId: await customerFor(user) });

  const rows = await liveRows(user.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].plan.code, "founder");
  assert.equal(rows[0].restriction, "NONE");
  assert.equal((await prisma.website.findUniqueOrThrow({ where: { id: site.id } })).isBlocked, false);
});

test("checkout is refused to a holder, to a subscriber, when sold out and when the tier has no price", { skip }, async () => {
  const holder = await newUser("holder");
  await buy(holder);
  await assert.rejects(startLifetimeCheckout(ctx, fake, holder.id, NOW), /already own/);

  const subscriber = await newUser("subscriber");
  await prisma.plan.update({ where: { id: growthId }, data: { providerPriceMonthlyId: GROWTH_M } });
  const sub = fake.completeCheckout({ customerId: subscriber.customerId, basePriceId: GROWTH_M, metadata: { userId: subscriber.id, planId: growthId, billingCycle: "MONTHLY" } });
  await syncSubscription(ctx, fake, sub);
  await assert.rejects(startLifetimeCheckout(ctx, fake, subscriber.id, NOW), /Cancel it first/);

  const late = await newUser("late");
  const taken = (await offer()).seatsTaken;
  // Shrink the offer to exactly what is taken: nothing left to sell.
  await prisma.lifetimeTier.update({ where: { tier: 1 }, data: { seats: taken } });
  for (const tier of [2, 3, 4]) await prisma.lifetimeTier.update({ where: { tier }, data: { seats: 0 } });
  try {
    assert.equal((await offer()).current, null);
    await assert.rejects(startLifetimeCheckout(ctx, fake, late.id, NOW), /has been sold/);
    // One more seat, but no provider price on its tier: not on sale.
    await prisma.lifetimeTier.update({ where: { tier: 2 }, data: { seats: 1, providerPriceId: null } });
    assert.equal((await offer()).purchasable, false);
    await assert.rejects(startLifetimeCheckout(ctx, fake, late.id, NOW), /not on sale yet/);
  } finally {
    for (const [i, t] of BILLING_CONFIG.lifetime.tiers.entries()) {
      await prisma.lifetimeTier.update({ where: { tier: i + 1 }, data: { seats: t.seats, providerPriceId: PRICE(i + 1) } });
    }
  }
  assert.equal((await purchases(late.id)).length, 0);
});

test("a partial refund keeps the plan; a full refund ends it, returns the seat and is safe to repeat", { skip }, async () => {
  const user = await newUser("refund");
  const txn = await buy(user);
  const taken = (await offer()).seatsTaken;

  assert.equal(await revokeLifetimeIfRefunded(ctx, fake, txn.id, NOW), "not_refunded");
  fake.refund(txn.id, 1_000);
  assert.equal(await revokeLifetimeIfRefunded(ctx, fake, txn.id, NOW), "not_refunded");
  assert.equal(await holdsLifetime(ctx, user.id), true);

  fake.refund(txn.id, TIER1.priceCents - 1_000);
  assert.equal(await revokeLifetimeIfRefunded(ctx, fake, txn.id, NOW), "revoked");
  const [purchase] = await purchases(user.id);
  assert.equal(purchase.status, "REFUNDED");
  assert.ok(purchase.refundedAt);
  assert.equal(await holdsLifetime(ctx, user.id), false);
  assert.equal((await offer()).seatsTaken, taken - 1);

  const rows = await liveRows(user.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].plan.code, "free", "back on the fallback plan");
  assert.deepEqual((await kinds(user.id)).filter((k) => k.startsWith("lifetime")), ["lifetime_granted", "lifetime_refunded"]);

  assert.equal(await revokeLifetimeIfRefunded(ctx, fake, txn.id, NOW), "already_revoked");
  // The paid event redelivered after the refund must not bring the plan back.
  assert.equal(await grantLifetimeForTransaction(ctx, txn, NOW, fake), "refunded");
  assert.equal(await holdsLifetime(ctx, user.id), false);
  assert.equal((await liveRows(user.id))[0].plan.code, "free");
  assert.equal(await revokeLifetimeIfRefunded(ctx, fake, "txn_unknown", NOW), "not_lifetime");
});

test("a chargeback ends the plan, and with the free plan retired the account has no plan", { skip }, async () => {
  setNoPlanPolicyForTests({ retired: true, freeRetiredAt: new Date("2020-01-01T00:00:00Z") });
  const user = await newUser("chargeback");
  const site = await prisma.website.create({ data: { name: "s", domain: `${marker}-cb.example.test`, userId: user.id } });
  const txn = await buy(user);
  fake.chargeback(txn.id);
  assert.equal(await revokeLifetimeIfRefunded(ctx, fake, txn.id, NOW), "revoked");
  const rows = await liveRows(user.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].plan.code, "free");
  assert.equal(rows[0].restriction, "NO_PLAN");
  assert.equal((await prisma.website.findUniqueOrThrow({ where: { id: site.id } })).isBlocked, true);
});

test("a holder who subscribes on top lands back on the Founder plan when the subscription ends", { skip }, async () => {
  const user = await newUser("ontop");
  await buy(user);
  await prisma.plan.update({ where: { id: growthId }, data: { providerPriceMonthlyId: GROWTH_M } });
  const sub = fake.completeCheckout({ customerId: user.customerId, basePriceId: GROWTH_M, metadata: { userId: user.id, planId: growthId, billingCycle: "MONTHLY" } });
  await syncSubscription(ctx, fake, sub);
  let rows = await liveRows(user.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].plan.code, "growth");
  assert.equal(await holdsLifetime(ctx, user.id), true, "the purchase outlives the row");

  // On Growth (30 sites) the account grew past Founder's 10.
  for (let i = 0; i < 12; i++) {
    await prisma.website.create({ data: { name: `s${i}`, domain: `${marker}-ontop-${i}.example.test`, userId: user.id, createdAt: at(-20 + i) } });
  }
  // The cancellation preview names the plan the account really returns to.
  const preview = await previewCancellation(ctx, user.id);
  assert.equal(preview.fallbackPlanName, "Founder");
  assert.equal(preview.noPlanAfter, null);
  assert.equal(preview.sitesThatWouldGoInactive.length, 2);

  // The same with the free plan retired: an owner has a plan to return to.
  setNoPlanPolicyForTests({ retired: true, freeRetiredAt: new Date("2020-01-01T00:00:00Z") });
  assert.equal((await previewCancellation(ctx, user.id)).noPlanAfter, null);
  await endSubscription(ctx, sub.id);
  rows = await liveRows(user.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].plan.code, "founder");
  assert.equal(rows[0].planId, founderId);
  assert.equal(rows[0].restriction, "NONE");
  assert.equal(await prisma.website.count({ where: { userId: user.id, isActive: true } }), 10, "Founder's site limit applies");
  assert.equal(await prisma.website.count({ where: { userId: user.id } }), 12, "nothing deleted");
});

test("webhooks end to end: transaction.completed grants, adjustment.updated revokes", { skip }, async () => {
  const user = await newUser("hooks");
  const handle = await startLifetimeCheckout(ctx, fake, user.id, NOW);
  const txn = pay(user.customerId, handle.kind === "overlay" ? handle.customData : {});
  const event = (type: string, data: unknown) => ({ id: `evt_${randomUUID()}`, type, createdAt: NOW, data });

  await handlePaddleEvent(ctx, fake, event("transaction.paid", { id: txn.id }));
  await handlePaddleEvent(ctx, fake, event("transaction.completed", { id: txn.id }));
  assert.equal((await liveRows(user.id))[0].plan.code, "founder");
  assert.equal((await purchases(user.id)).length, 1);
  assert.equal(await prisma.billingInvoice.count({ where: { providerInvoiceId: txn.id } }), 1, "the invoice is recorded");

  // A refund asked for but not yet approved changes nothing.
  await handlePaddleEvent(ctx, fake, event("adjustment.created", { id: "adj_1", transaction_id: txn.id, action: "refund", status: "pending_approval" }));
  assert.equal(await holdsLifetime(ctx, user.id), true);

  fake.refund(txn.id, TIER1.priceCents);
  await handlePaddleEvent(ctx, fake, event("adjustment.updated", { id: "adj_1", transaction_id: txn.id, action: "refund", status: "approved" }));
  assert.equal(await holdsLifetime(ctx, user.id), false);
  assert.equal((await liveRows(user.id))[0].plan.code, "free");
  await prisma.billingInvoice.deleteMany({ where: { providerInvoiceId: txn.id } });
});
