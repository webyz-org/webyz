import type { AppContext } from "../../../lib/context.js";
import {
  isValidEntitlements,
  parseEntitlements,
  type Entitlements,
  type FeatureKey,
  type LimitKey,
} from "../catalog/entitlements.schema.js";
import { getLimit, hasFeature } from "../catalog/entitlements.schema.js";
import { isNoPlanRow, noPlanTimeline } from "../no-plan/no-plan.js";

export { getLimit, hasFeature };
export type { Entitlements, FeatureKey, LimitKey };

const CACHE_PREFIX = "ent:";
const CACHE_TTL = 60; // seconds

/**
 * Subscription statuses that grant the plan's entitlements. UNPAID keeps them
 * because the customer may have prepaid (annual base) and only a usage
 * invoice failed; ingest is restricted by the access state instead.
 */
export const LIVE_STATUSES = ["ACTIVE", "TRIALING", "PAST_DUE", "UNPAID"] as const;

export type ResolvedEntitlements = {
  planId: string;
  planCode: string;
  planName: string;
  subscriptionId: string | null;
  entitlements: Entitlements;
  /**
   * Set when the account has no plan (core/billing/no-plan): ISO instants at
   * which its dashboards lock and its sites are deleted. Absent on a copy
   * cached by an older release, which reads as "has a plan" for at most the
   * cache's minute.
   */
  noPlan?: { readOnlyUntil: string; deleteAt: string } | null;
};

/** True once a no-plan account's read-only period is over. */
export const isDashboardLocked = (resolved: Pick<ResolvedEntitlements, "noPlan">, now: Date = new Date()) =>
  Boolean(resolved.noPlan) && now.getTime() >= new Date(resolved.noPlan!.readOnlyUntil).getTime();

/**
 * What a user is allowed right now: user -> live subscription -> plan ->
 * entitlements JSON. A user without a live subscription gets the free plan, so
 * every check has an answer even on a half-migrated database.
 *
 * Cached for a minute per user. Call `invalidateEntitlements` after any
 * subscription change so upgrades apply immediately.
 */
export const getEntitlements = async (
  ctx: Pick<AppContext, "prisma" | "redis">,
  userId: string,
): Promise<ResolvedEntitlements> => {
  const key = `${CACHE_PREFIX}${userId}`;

  const cached = await ctx.redis.get(key).catch(() => null);
  if (cached) {
    try {
      const parsed = JSON.parse(cached) as ResolvedEntitlements;
      // A copy cached by a release that knew fewer entitlement keys would
      // answer `undefined` for a new limit, and a comparison with undefined
      // enforces nothing. Only a complete copy is served.
      if (isValidEntitlements(parsed.entitlements)) return parsed;
    } catch {
      // fall through to the database
    }
  }

  const resolved = await resolveEntitlements(ctx, userId);

  await ctx.redis.setex(key, CACHE_TTL, JSON.stringify(resolved)).catch(() => {});
  return resolved;
};

export const invalidateEntitlements = async (
  ctx: Pick<AppContext, "redis">,
  userId: string,
) => {
  await ctx.redis.del(`${CACHE_PREFIX}${userId}`).catch(() => {});
};

const resolveEntitlements = async (
  { prisma }: Pick<AppContext, "prisma">,
  userId: string,
): Promise<ResolvedEntitlements> => {
  const subscription = await prisma.subscription.findFirst({
    where: { userId, status: { in: [...LIVE_STATUSES] } },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      status: true,
      createdAt: true,
      restriction: true,
      restrictedAt: true,
      plan: { select: { id: true, code: true, name: true, entitlements: true, isFree: true } },
    },
  });

  const plan =
    subscription?.plan ??
    (await prisma.plan.findFirst({
      where: { isFree: true },
      select: { id: true, code: true, name: true, entitlements: true, isFree: true },
    }));

  if (!plan) {
    throw new Error("No free plan configured; run prisma:seed");
  }

  // No plan: the fallback row grants nothing. Its numbers still answer limit
  // checks (nothing may be added to such an account anyway), but nothing may
  // keep running on its behalf, so uptime monitors are parked, not deleted.
  let entitlements = parseEntitlements(plan.entitlements);
  const isNoPlan = subscription !== null && isNoPlanRow(subscription);
  // The clock is the restriction's own stamp; a row not stamped yet started now.
  const timeline = isNoPlan
    ? noPlanTimeline(subscription.restriction === "NO_PLAN" && subscription.restrictedAt ? subscription.restrictedAt : new Date())
    : null;
  const noPlan = timeline
    ? { readOnlyUntil: timeline.readOnlyUntil.toISOString(), deleteAt: timeline.deleteAt.toISOString() }
    : null;

  if (isNoPlan) {
    // Read-only means the customer can still see and export what they had.
    // History and exports therefore follow the plan that ended, not the
    // fallback row, whose short retention would hide most of the data in the
    // weeks before it is deleted.
    const ended = await prisma.subscription.findFirst({
      where: { userId, id: { not: subscription.id }, plan: { isFree: false } },
      orderBy: { createdAt: "desc" },
      select: { plan: { select: { entitlements: true } } },
    });
    const had = ended ? parseEntitlements(ended.plan.entitlements) : null;
    entitlements = {
      ...entitlements,
      retention_days: Math.max(entitlements.retention_days, had?.retention_days ?? 0),
      exports: entitlements.exports || Boolean(had?.exports),
      uptime_monitors: 0,
    };
  }

  return {
    planId: plan.id,
    planCode: plan.code,
    planName: plan.name,
    subscriptionId: subscription?.id ?? null,
    entitlements,
    noPlan,
  };
};
