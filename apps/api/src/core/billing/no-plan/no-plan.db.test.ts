/**
 * The no-plan state against real Postgres: what happens once the free plan is
 * retired. Run with RUN_DB_TESTS=1. Emails go through the console transport.
 *
 * Every job-wide call passes a scope, so nothing here touches another account
 * in the development database.
 */
import "dotenv/config";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../../generated/prisma/client.js";
import type { AppContext } from "../../../lib/context.js";
import { closeRedis } from "../../../lib/redis.js";
import { BILLING_CONFIG } from "../catalog/billing.config.js";
import { PLAN_CATALOG, planRowFromCatalog } from "../catalog/index.js";
import { getEntitlements, isDashboardLocked } from "../entitlements/entitlement.service.js";
import { setBillingProvider } from "../provider/index.js";
import { reconcileRestriction } from "../state/restriction.service.js";
import { previewCancellation } from "../subscription/plan-change.service.js";
import { expireTrials, startSubscriptionForNewUser } from "../trial/trial.service.js";
import { getUsageSummary } from "../usage/usage.service.js";
import { checkIngestAllowed } from "../../tracker/tracking.service.js";
import { createWebsite } from "../../website/website.service.js";
import { setNoPlanPolicyForTests } from "./no-plan.js";
import { retireLegacyFreeAccounts, runNoPlanLifecycle } from "./no-plan.service.js";

const RUN = process.env.RUN_DB_TESTS === "1" && Boolean(process.env.DATABASE_URL);
const skip = RUN ? false : "set RUN_DB_TESTS=1 with DATABASE_URL to run";

const DAY = 86_400_000;
const NOW = new Date();
const at = (days: number) => new Date(NOW.getTime() + days * DAY);
/** Long before any row a test creates, so new free rows are no-plan rows. */
const RETIRED_AT = new Date("2020-01-01T00:00:00Z");
const noRedis = { get: async () => null, setex: async () => "OK", del: async () => 1 } as unknown as Redis;

let prisma: PrismaClient;
let ctx: AppContext;
const marker = `noplan-${randomUUID()}`;
const userIds: string[] = [];

const newUser = async (label: string) => {
  const user = await prisma.user.create({
    data: { name: `${marker} ${label}`, email: `${marker}-${label}@example.test`, provider: "email", emailVerifiedAt: at(-100) },
  });
  userIds.push(user.id);
  return user;
};
const addSite = (userId: string, label: string, data: { isActive?: boolean; restrictionReason?: string } = {}) =>
  prisma.website.create({ data: { name: label, domain: `${marker}-${label}.example.test`, userId, ...data } });
const live = (userId: string) =>
  prisma.subscription.findFirstOrThrow({
    where: { userId, status: { in: ["ACTIVE", "TRIALING", "PAST_DUE", "UNPAID"] } },
    orderBy: { createdAt: "desc" },
    include: { plan: true },
  });
const kinds = async (subscriptionId: string) =>
  (await prisma.billingNotification.findMany({ where: { subscriptionId }, orderBy: { sentAt: "asc" } })).map((n) => n.kind);
const sites = (userId: string) => prisma.website.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });

/** An account whose trial has just ended with the free plan retired: no plan since `sinceDays` ago. */
const noPlanAccount = async (label: string, sinceDays: number, siteLabels: string[] = ["a"]) => {
  const user = await newUser(label);
  await startSubscriptionForNewUser(ctx, user.id, at(-40));
  for (const s of siteLabels) await addSite(user.id, `${label}-${s}`);
  await expireTrials(ctx, NOW, { userIds: [user.id] });
  const row = await live(user.id);
  assert.equal(row.restriction, "NO_PLAN");
  const since = at(sinceDays);
  await prisma.subscription.update({ where: { id: row.id }, data: { restrictedAt: since } });
  // The notice the expiry sent belongs to this stretch, whose start the
  // fixture has just moved.
  await prisma.billingNotification.updateMany({
    where: { subscriptionId: row.id, kind: "no_plan_started" },
    data: { scopeKey: `${row.id}:${since.toISOString()}` },
  });
  return { user, subId: row.id, since };
};

const purged: string[] = [];
/** What the provider would answer; a test flips it. */
let providerSaysPaid = false;
const deps = {
  // Tests run on the console transport, which the job refuses to act on.
  canEmail: true,
  purgeSite: async (siteId: string) => {
    purged.push(siteId);
  },
  paidSince: async () => providerSaysPaid,
};
const run = (userId: string, now: Date) => runNoPlanLifecycle(ctx, deps, now, { userIds: [userId] });
const retire = (userId: string) => retireLegacyFreeAccounts(ctx, NOW, { userIds: [userId] }, { canEmail: true });
/** The notification scope of one stretch without a plan. */
const stretch = (subId: string, since: Date) => `${subId}:${since.toISOString()}`;
const NOTHING = { started: 0, lockWarnings: 0, deleteWarnings: 0, accountsDeleted: 0, sitesDeleted: 0 };

before(async () => {
  if (!RUN) return;
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
  ctx = { prisma, redis: noRedis, clickhouse: {} as never };
  for (const code of ["free", "growth"] as const) {
    const def = PLAN_CATALOG.find((p) => p.code === code)!;
    await prisma.plan.upsert({ where: { code }, update: {}, create: planRowFromCatalog(def, 0) });
  }
});

beforeEach(() => {
  if (!RUN) return;
  setBillingProvider(null);
  setNoPlanPolicyForTests({ retired: true, freeRetiredAt: RETIRED_AT });
  purged.length = 0;
  providerSaysPaid = false;
});

after(async () => {
  setNoPlanPolicyForTests(null);
  // The ingest guard import opens the realtime publisher's Redis connection
  // at module load. Close it or the runner never exits.
  await closeRedis();
  if (!RUN) return;
  await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => {});
  await prisma.$disconnect();
});

test("a trial that ends leaves the account with no plan: every site paused, none made inactive, one notice", { skip }, async () => {
  const user = await newUser("expiry");
  await startSubscriptionForNewUser(ctx, user.id, at(-40));
  const a = await addSite(user.id, "expiry-a");
  await addSite(user.id, "expiry-b");
  await addSite(user.id, "expiry-c");

  assert.equal(await expireTrials(ctx, NOW, { userIds: [user.id] }), 1);

  const row = await live(user.id);
  assert.equal(row.plan.isFree, true);
  assert.equal(row.restriction, "NO_PLAN");
  assert.ok(row.restrictedAt);

  const after = await sites(user.id);
  assert.equal(after.length, 3);
  // Paused by the restriction, not by the free plan's one-site limit: buying
  // a plan must bring every site back, not one.
  assert.deepEqual(after.map((s) => s.isBlocked), [true, true, true]);
  assert.deepEqual(after.map((s) => s.isActive), [true, true, true]);

  const ingest = await checkIngestAllowed(ctx, a.id);
  assert.equal(ingest.allowed, false);
  assert.equal(!ingest.allowed && ingest.code, "no_plan");

  assert.deepEqual(await kinds(row.id), ["no_plan_started"]);

  const summary = await getUsageSummary(ctx, user.id);
  assert.equal(summary.access.state, "NO_PLAN");
  assert.equal(summary.access.dashboardAllowed, true);
  assert.equal(summary.access.readOnlyUntil?.getTime(), row.restrictedAt!.getTime() + 30 * DAY);
  assert.equal(summary.access.deleteAt?.getTime(), row.restrictedAt!.getTime() + 60 * DAY);
});

test("with the free plan on, the same expiry lands on Free and keeps collecting", { skip }, async () => {
  setNoPlanPolicyForTests({ retired: false });
  const user = await newUser("free-on");
  await startSubscriptionForNewUser(ctx, user.id, at(-40));
  const a = await addSite(user.id, "free-on-a");
  await expireTrials(ctx, NOW, { userIds: [user.id] });

  const row = await live(user.id);
  assert.equal(row.plan.isFree, true);
  assert.equal(row.restriction, "NONE");
  assert.equal((await checkIngestAllowed(ctx, a.id)).allowed, true);
  // And the no-plan job does nothing at all on such a server.
  assert.deepEqual(await run(user.id, at(90)), NOTHING);
  assert.equal((await sites(user.id)).length, 1);
});

test("nothing can be added to an account without a plan, and its entitlements say when it locks", { skip }, async () => {
  const { user, since } = await noPlanAccount("add", -1);
  await assert.rejects(
    createWebsite(ctx, user.id, { name: "more", domain: `${marker}-more.example.test` }),
    (err: { code?: string; statusCode?: number }) => err.code === "PLAN_REQUIRED" && err.statusCode === 402,
  );
  const resolved = await getEntitlements(ctx, user.id);
  assert.equal(resolved.noPlan?.readOnlyUntil, new Date(since.getTime() + 30 * DAY).toISOString());
  assert.equal(resolved.entitlements.uptime_monitors, 0);
  assert.equal(isDashboardLocked(resolved, at(28)), false);
  assert.equal(isDashboardLocked(resolved, at(29)), true);
});

test("a legacy free account is never 'no plan': it gets notice and a fresh trial, once", { skip }, async () => {
  // Retirement date in the future of this row: the account was promised Free.
  setNoPlanPolicyForTests({ retired: true, freeRetiredAt: at(1) });
  const user = await newUser("legacy");
  // It used its trial long ago; the retirement trial is given regardless.
  await prisma.user.update({ where: { id: user.id }, data: { trialUsedAt: at(-200) } });
  const free = await prisma.plan.findFirstOrThrow({ where: { isFree: true } });
  const freeRow = await prisma.subscription.create({
    data: { userId: user.id, planId: free.id, status: "ACTIVE", billingCycle: "MONTHLY", currentPeriodStart: at(-5), currentPeriodEnd: at(25) },
  });
  const a = await addSite(user.id, "legacy-a");
  await addSite(user.id, "legacy-b", { isActive: false, restrictionReason: "TRIAL_ENDED" });

  // The restriction writer leaves it alone until it has been moved.
  assert.equal((await reconcileRestriction(ctx, user.id, NOW)).decision.restriction, "NONE");
  assert.equal((await checkIngestAllowed(ctx, a.id)).allowed, true);
  assert.equal((await run(user.id, NOW)).started, 0);

  assert.equal(await retire(user.id), 1);

  const row = await live(user.id);
  assert.equal(row.status, "TRIALING");
  assert.equal(row.plan.code, BILLING_CONFIG.trial.planCode);
  assert.equal(row.trialEndsAt?.getTime(), NOW.getTime() + BILLING_CONFIG.trial.days * DAY);
  assert.equal((await prisma.subscription.findUniqueOrThrow({ where: { id: freeRow.id } })).status, "CANCELED");
  assert.deepEqual(await kinds(freeRow.id), ["free_plan_retired"]);
  // The site the free limit had switched off comes back with the trial.
  assert.deepEqual((await sites(user.id)).map((s) => s.isActive), [true, true]);
  assert.equal((await checkIngestAllowed(ctx, a.id)).allowed, true);

  // Idempotent: nothing left to move, no second email, no second trial.
  assert.equal(await retire(user.id), 0);
  assert.equal(await prisma.subscription.count({ where: { userId: user.id, status: "TRIALING" } }), 1);
});

test("retirement does nothing while the free plan is on", { skip }, async () => {
  setNoPlanPolicyForTests({ retired: false, freeRetiredAt: at(1) });
  const user = await newUser("legacy-on");
  const free = await prisma.plan.findFirstOrThrow({ where: { isFree: true } });
  await prisma.subscription.create({ data: { userId: user.id, planId: free.id, status: "ACTIVE", billingCycle: "MONTHLY" } });
  assert.equal(await retire(user.id), 0);
  assert.equal((await live(user.id)).plan.isFree, true);
});

test("the warnings go out once each: before the lock, then seven days and one day before deletion", { skip }, async () => {
  const { user, subId, since } = await noPlanAccount("warn", 0);
  const day = (n: number) => new Date(since.getTime() + n * DAY + 60_000);

  // The account already has its notice from the expiry.
  assert.deepEqual(await run(user.id, day(1)), NOTHING);
  assert.equal((await run(user.id, day(26))).lockWarnings, 0);
  assert.equal((await run(user.id, day(27))).lockWarnings, 1);
  assert.equal((await run(user.id, day(28))).lockWarnings, 0);

  assert.equal((await run(user.id, day(52))).deleteWarnings, 0);
  assert.equal((await run(user.id, day(53))).deleteWarnings, 1);
  assert.equal((await run(user.id, day(55))).deleteWarnings, 0);
  assert.equal((await run(user.id, day(59))).deleteWarnings, 1);
  assert.equal((await run(user.id, day(59.5))).deleteWarnings, 0);

  assert.deepEqual(await kinds(subId), [
    "no_plan_started",
    "no_plan_lock_warning",
    "no_plan_delete_warning_7d",
    "no_plan_delete_warning_1d",
  ]);
  // Nothing was deleted by any of that.
  assert.equal((await sites(user.id)).length, 1);
  assert.deepEqual(purged, []);
});

test("at day 60, with a warning delivered long enough ago, the sites and their analytics go and the account stays", { skip }, async () => {
  const { user, subId, since } = await noPlanAccount("delete", -61, ["a", "b"]);
  const ids = (await sites(user.id)).map((s) => s.id);
  // The seven day warning went out on day 53.
  await prisma.billingNotification.create({
    data: { subscriptionId: subId, kind: "no_plan_delete_warning_7d", scopeKey: stretch(subId, since), delivered: true, sentAt: new Date(since.getTime() + 53 * DAY) },
  });

  const result = await run(user.id, NOW);
  assert.equal(result.accountsDeleted, 1);
  assert.equal(result.sitesDeleted, 2);
  assert.equal((await sites(user.id)).length, 0);
  assert.deepEqual([...purged].sort(), [...ids].sort());

  // The account and its fallback row are still there, and it was told.
  assert.ok(await prisma.user.findUnique({ where: { id: user.id } }));
  assert.equal((await live(user.id)).id, subId);
  assert.ok((await kinds(subId)).includes("no_plan_deleted"));

  // A later run finds nothing to do.
  assert.deepEqual(await run(user.id, at(1)), NOTHING);
});

test("deletion never happens unannounced: overdue with no delivered warning, the warning goes first and the data waits", { skip }, async () => {
  const { user, subId } = await noPlanAccount("unwarned", -75);

  const first = await run(user.id, NOW);
  assert.equal(first.sitesDeleted, 0);
  assert.equal(first.deleteWarnings, 1);
  assert.equal((await sites(user.id)).length, 1);
  assert.ok((await kinds(subId)).includes("no_plan_delete_warning_7d"));

  // Still inside the promised gap after that warning: nothing goes.
  assert.equal((await run(user.id, at(BILLING_CONFIG.noPlan.minDaysBetweenWarningAndDelete - 1))).sitesDeleted, 0);
  assert.equal((await sites(user.id)).length, 1);

  // Once the gap has passed, it does.
  const later = await run(user.id, at(BILLING_CONFIG.noPlan.minDaysBetweenWarningAndDelete + 0.1));
  assert.equal(later.sitesDeleted, 1);
  assert.equal((await sites(user.id)).length, 0);
});

test("a warning that was not delivered does not count", { skip }, async () => {
  const { user, subId, since } = await noPlanAccount("undelivered", -61);
  await prisma.billingNotification.create({
    data: { subscriptionId: subId, kind: "no_plan_delete_warning_1d", scopeKey: stretch(subId, since), delivered: false, sentAt: new Date(since.getTime() + 53 * DAY) },
  });
  assert.equal((await run(user.id, NOW)).sitesDeleted, 0);
  assert.equal((await sites(user.id)).length, 1);
});

test("an account that got a plan in the meantime keeps everything", { skip }, async () => {
  const { user, subId, since } = await noPlanAccount("rescued", -61);
  await prisma.billingNotification.create({
    data: { subscriptionId: subId, kind: "no_plan_delete_warning_7d", scopeKey: stretch(subId, since), delivered: true, sentAt: new Date(since.getTime() + 53 * DAY) },
  });
  // A paid plan replaces the fallback row, as checkout does.
  const growth = await prisma.plan.findUniqueOrThrow({ where: { code: "growth" } });
  await prisma.subscription.update({ where: { id: subId }, data: { status: "CANCELED", canceledAt: NOW, restriction: "NONE", restrictedAt: null } });
  await prisma.subscription.create({
    data: {
      userId: user.id,
      planId: growth.id,
      status: "ACTIVE",
      billingCycle: "MONTHLY",
      providerSubscriptionId: `sub_${randomUUID()}`,
      currentPeriodStart: NOW,
      currentPeriodEnd: at(30),
    },
  });
  await reconcileRestriction(ctx, user.id, NOW);

  assert.deepEqual(await run(user.id, NOW), NOTHING);
  const kept = await sites(user.id);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].isBlocked, false);
  assert.deepEqual(purged, []);
});

test("the scope holds: another account's overdue data is not touched", { skip }, async () => {
  const mine = await noPlanAccount("scope-mine", -1);
  const other = await noPlanAccount("scope-other", -61);
  await prisma.billingNotification.create({
    data: { subscriptionId: other.subId, kind: "no_plan_delete_warning_7d", scopeKey: stretch(other.subId, other.since), delivered: true, sentAt: new Date(other.since.getTime() + 53 * DAY) },
  });
  await run(mine.user.id, NOW);
  assert.equal((await sites(other.user.id)).length, 1);
});

test("a signup that has not confirmed its address is never told a plan ended", { skip }, async () => {
  const user = await newUser("unverified");
  await prisma.user.update({ where: { id: user.id }, data: { emailVerifiedAt: null } });
  const free = await prisma.plan.findFirstOrThrow({ where: { isFree: true } });
  const row = await prisma.subscription.create({ data: { userId: user.id, planId: free.id, status: "ACTIVE", billingCycle: "MONTHLY" } });
  await reconcileRestriction(ctx, user.id, NOW);
  assert.equal((await live(user.id)).restriction, "NO_PLAN");

  assert.deepEqual(await run(user.id, at(90)), NOTHING);
  assert.deepEqual(await kinds(row.id), []);
});

test("cancelling a paid plan is previewed as ending in no plan, with the dates' lengths", { skip }, async () => {
  const user = await newUser("cancel-preview");
  const growth = await prisma.plan.findUniqueOrThrow({ where: { code: "growth" } });
  await prisma.subscription.create({
    data: {
      userId: user.id,
      planId: growth.id,
      status: "ACTIVE",
      billingCycle: "MONTHLY",
      providerSubscriptionId: `sub_${randomUUID()}`,
      currentPeriodStart: NOW,
      currentPeriodEnd: at(30),
      basePeriodStart: NOW,
      basePeriodEnd: at(30),
    },
  });
  await addSite(user.id, "cancel-a");
  await addSite(user.id, "cancel-b");

  const preview = await previewCancellation(ctx, user.id);
  assert.deepEqual(preview.noPlanAfter, { readOnlyDays: 30, deleteAfterDays: 60 });
  assert.deepEqual(preview.sitesThatWouldGoInactive, []);
  assert.match(preview.notes.join(" "), /no plan/);
  assert.doesNotMatch(preview.notes.join(" "), /Free plan/);

  setNoPlanPolicyForTests({ retired: false });
  const withFree = await previewCancellation(ctx, user.id);
  assert.equal(withFree.noPlanAfter, null);
  assert.equal(withFree.sitesThatWouldGoInactive.length, 1);
});

// ─── Guards found in review ──────────────────────────────────────────────────

test("without a mail provider nothing is said, moved or deleted", { skip }, async () => {
  const { user, subId, since } = await noPlanAccount("no-mail", -61);
  await prisma.billingNotification.create({
    data: { subscriptionId: subId, kind: "no_plan_delete_warning_7d", scopeKey: stretch(subId, since), delivered: true, sentAt: new Date(since.getTime() + 53 * DAY) },
  });
  const result = await runNoPlanLifecycle(ctx, { ...deps, canEmail: false }, NOW, { userIds: [user.id] });
  assert.deepEqual(result, NOTHING);
  assert.equal((await sites(user.id)).length, 1);

  setNoPlanPolicyForTests({ retired: true, freeRetiredAt: at(1) });
  const legacy = await newUser("no-mail-legacy");
  const free = await prisma.plan.findFirstOrThrow({ where: { isFree: true } });
  await prisma.subscription.create({ data: { userId: legacy.id, planId: free.id, status: "ACTIVE", billingCycle: "MONTHLY" } });
  assert.equal(await retireLegacyFreeAccounts(ctx, NOW, { userIds: [legacy.id] }, { canEmail: false }), 0);
  assert.equal((await live(legacy.id)).plan.isFree, true);
});

test("a warning from an earlier stretch is not this stretch's notice: the clock restarted, so the warnings do too", { skip }, async () => {
  const { user, subId, since } = await noPlanAccount("restart", -61);
  // Warned during a stretch that began 200 days ago; the switch went on and
  // off again since, and this stretch began 61 days ago.
  const earlier = new Date(since.getTime() - 139 * DAY);
  await prisma.billingNotification.create({
    data: { subscriptionId: subId, kind: "no_plan_delete_warning_7d", scopeKey: stretch(subId, earlier), delivered: true, sentAt: new Date(earlier.getTime() + 53 * DAY) },
  });

  const first = await run(user.id, NOW);
  assert.equal(first.sitesDeleted, 0);
  assert.equal(first.deleteWarnings, 1);
  assert.equal((await sites(user.id)).length, 1);
});

test("a payment the provider knows about stops deletion even with no local trace of it", { skip }, async () => {
  const { user, subId, since } = await noPlanAccount("paid-elsewhere", -61);
  await prisma.user.update({ where: { id: user.id }, data: { providerCustomerId: `ctm_${randomUUID()}` } });
  await prisma.billingNotification.create({
    data: { subscriptionId: subId, kind: "no_plan_delete_warning_7d", scopeKey: stretch(subId, since), delivered: true, sentAt: new Date(since.getTime() + 53 * DAY) },
  });

  providerSaysPaid = true;
  assert.equal((await run(user.id, NOW)).sitesDeleted, 0);
  assert.equal((await sites(user.id)).length, 1);

  // Not being able to ask is treated the same way.
  const failing = { ...deps, paidSince: async () => { throw new Error("provider down"); } };
  assert.equal((await runNoPlanLifecycle(ctx, failing, NOW, { userIds: [user.id] })).sitesDeleted, 0);
  assert.equal((await sites(user.id)).length, 1);

  providerSaysPaid = false;
  assert.equal((await run(user.id, NOW)).sitesDeleted, 1);
});

test("a second live row beside the fallback row stops deletion, whichever is newer", { skip }, async () => {
  const { user, subId, since } = await noPlanAccount("two-rows", -61);
  await prisma.billingNotification.create({
    data: { subscriptionId: subId, kind: "no_plan_delete_warning_7d", scopeKey: stretch(subId, since), delivered: true, sentAt: new Date(since.getTime() + 53 * DAY) },
  });
  // The race the lock now prevents, forced by hand: a paid row OLDER than the
  // fallback row, so "newest live row" still names the fallback.
  const growth = await prisma.plan.findUniqueOrThrow({ where: { code: "growth" } });
  await prisma.subscription.create({
    data: { userId: user.id, planId: growth.id, status: "ACTIVE", billingCycle: "YEARLY", providerSubscriptionId: `sub_${randomUUID()}`, createdAt: at(-400) },
  });
  assert.equal((await run(user.id, NOW)).sitesDeleted, 0);
  assert.equal((await sites(user.id)).length, 1);
});

test("the read-only period shows what the ended plan showed: its history and its exports", { skip }, async () => {
  const { user } = await noPlanAccount("read-side", -1);
  const growth = PLAN_CATALOG.find((p) => p.code === "growth")!.entitlements;
  const free = PLAN_CATALOG.find((p) => p.code === "free")!.entitlements;
  const resolved = await getEntitlements(ctx, user.id);
  assert.equal(resolved.entitlements.retention_days, growth.retention_days);
  assert.equal(resolved.entitlements.exports, true);
  // Everything that would add or run something stays at the fallback row's level.
  assert.equal(resolved.entitlements.sites, free.sites);
  assert.equal(resolved.entitlements.api_access, free.api_access);
});

test("an old fallback row that was never stamped starts its clock now, not at its creation", { skip }, async () => {
  const user = await newUser("unstamped");
  const free = await prisma.plan.findFirstOrThrow({ where: { isFree: true } });
  await prisma.subscription.create({
    data: { userId: user.id, planId: free.id, status: "ACTIVE", billingCycle: "MONTHLY", createdAt: at(-45) },
  });
  // 45 days old, but nobody has told this account anything yet.
  const resolved = await getEntitlements(ctx, user.id);
  assert.equal(isDashboardLocked(resolved), false);
  const summary = await getUsageSummary(ctx, user.id);
  assert.equal(summary.access.state, "NO_PLAN");
  assert.equal(summary.access.dashboardAllowed, true);

  // The writer stamps it with the wall clock, whatever `now` it was handed.
  await reconcileRestriction(ctx, user.id, at(-400));
  const row = await live(user.id);
  assert.equal(row.restriction, "NO_PLAN");
  assert.ok(Math.abs(row.restrictedAt!.getTime() - Date.now()) < 60_000);
});
