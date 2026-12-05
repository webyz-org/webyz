import type { AppContext } from "../../../lib/context.js";
import { BILLING_CONFIG } from "../catalog/billing.config.js";
import { parseEntitlements } from "../catalog/entitlements.schema.js";
import { invalidateEntitlements, LIVE_STATUSES } from "../entitlements/entitlement.service.js";
import { notifyOnce, type NotificationKind } from "../notifications/notification.service.js";
import { reconcileRestriction } from "../state/restriction.service.js";
import { reconcileSitesToLimit } from "../subscription/site-limit.service.js";
import { closeOpenPeriods } from "../usage/aggregation.service.js";
import {
  dashboardLockWarningEmail,
  dataDeletedEmail,
  dataDeletionWarningEmail,
  freePlanRetiredEmail,
  planEndedEmail,
} from "../../email/templates/index.js";
import { emailDeliveryConfigured } from "../../email/email.service.js";
import { currentNoPlanPolicy, daysUntil, dueWarning, freePlanRetired, isNoPlanRow, noPlanTimeline } from "./no-plan.js";

type Deps = Pick<AppContext, "prisma" | "redis">;

/** Restrict a job-wide function to these users. Production runs unscoped; database tests MUST pass it. */
export type NoPlanScope = { userIds?: string[] };
const userScope = (scope?: NoPlanScope) => (scope?.userIds ? { userId: { in: scope.userIds } } : {});

const DAY = 86_400_000;
const config = () => BILLING_CONFIG.noPlan;

const deleteWarningKind = (days: number): NotificationKind =>
  days <= 1 ? "no_plan_delete_warning_1d" : "no_plan_delete_warning_7d";
const DELETE_WARNING_KINDS: NotificationKind[] = ["no_plan_delete_warning_7d", "no_plan_delete_warning_1d"];

/**
 * Everything said about one stretch without a plan is keyed by the row and
 * the instant that stretch began. The same fallback row can lose and regain
 * the restriction (the switch turned on and off again), which restarts the
 * clock; a warning sent in an earlier stretch must neither silence this one's
 * nor count as its notice.
 */
const stretchKey = (subscriptionId: string, since: Date) => `${subscriptionId}:${since.toISOString()}`;

/**
 * Whether email can reach anyone. Nothing here may act without it: the
 * console transport reports every message as sent, and a notice nobody
 * received is not a notice. Injectable because tests run on that transport.
 */
type EmailGate = { canEmail?: boolean };
const canEmail = (gate?: EmailGate) => gate?.canEmail ?? emailDeliveryConfigured();
let warnedNoEmail = false;
const refuseWithoutEmail = (what: string) => {
  if (!warnedNoEmail) console.error(`[no-plan] ${what} skipped: no mail provider is configured (set RESEND_API_KEY). Nothing is changed or deleted unannounced.`);
  warnedNoEmail = true;
};

/**
 * Tell an account, once, that it has no plan and what happens next. Called by
 * the flows that end a plan so the email is prompt, and by the hourly
 * lifecycle for anything that got here another way.
 */
export const notifyNoPlanStarted = async (
  ctx: Deps,
  sub: { id: string; restrictedAt: Date | null; createdAt: Date; user: { email: string; name: string } },
  input: { endedPlanName: string | null; wasTrial: boolean },
) => {
  const timeline = noPlanTimeline(sub.restrictedAt ?? sub.createdAt);
  return notifyOnce(ctx, {
    subscriptionId: sub.id,
    kind: "no_plan_started",
    scopeKey: stretchKey(sub.id, timeline.since),
    message: planEndedEmail(sub.user.email, {
      name: sub.user.name,
      endedPlanName: input.endedPlanName,
      wasTrial: input.wasTrial,
      readOnlyUntil: timeline.readOnlyUntil,
      deleteAt: timeline.deleteAt,
    }),
  });
};

/**
 * Retiring the free plan, for the accounts that were on it.
 *
 * A free row from before `freeRetiredAt` is never treated as "no plan". This
 * step gives each such account notice and a fresh trial of the trial plan,
 * whatever trials it had before: the email goes first, and the account is
 * only converted once the email was accepted, so nobody loses the free plan
 * without being told. A refused email leaves the account exactly as it was
 * for the next run. Bounded per run so a large backlog cannot exhaust the
 * mail provider's rate limit in one go.
 */
export const retireLegacyFreeAccounts = async (ctx: Deps, now = new Date(), scope?: NoPlanScope, gate?: EmailGate) => {
  if (!freePlanRetired()) return 0;
  if (!canEmail(gate)) {
    refuseWithoutEmail("retiring legacy free accounts");
    return 0;
  }
  const { prisma } = ctx;
  const policy = currentNoPlanPolicy();

  const trialPlan = await prisma.plan.findUnique({ where: { code: BILLING_CONFIG.trial.planCode } });
  if (!trialPlan) {
    console.error(`[no-plan] trial plan "${BILLING_CONFIG.trial.planCode}" is missing; run prisma:seed`);
    return 0;
  }

  const legacy = await prisma.subscription.findMany({
    where: {
      ...userScope(scope),
      status: "ACTIVE",
      plan: { isFree: true },
      createdAt: { lt: policy.freeRetiredAt },
      // An unconfirmed signup starts its trial when it confirms; nothing to retire.
      user: { emailVerifiedAt: { not: null } },
    },
    orderBy: { createdAt: "asc" },
    take: config().retirementBatch,
    include: { user: { select: { id: true, email: true, name: true } } },
  });

  const trialDays = BILLING_CONFIG.trial.days;
  const ents = parseEntitlements(trialPlan.entitlements);
  let retired = 0;

  for (const free of legacy) {
    // Read again: the list is a moment old. Only an account whose one live
    // row is still this free row is told anything or moved anywhere.
    const liveRows = await prisma.subscription.findMany({
      where: { userId: free.userId, status: { in: [...LIVE_STATUSES] } },
      select: { id: true },
    });
    if (liveRows.length !== 1 || liveRows[0].id !== free.id) continue;

    const endsAt = new Date(now.getTime() + trialDays * DAY);
    const outcome = await notifyOnce(ctx, {
      subscriptionId: free.id,
      kind: "free_plan_retired",
      scopeKey: free.id,
      message: freePlanRetiredEmail(free.user.email, {
        name: free.user.name,
        planName: trialPlan.name,
        days: trialDays,
        endsAt,
        includedEvents: ents.events_per_period,
        sites: ents.sites,
        readOnlyDays: config().readOnlyDays,
        deleteAfterDays: config().deleteAfterDays,
      }),
    });
    // "duplicate" means an earlier run sent the notice and stopped before
    // converting; finish the job. "failed" means nobody was told: leave it.
    if (outcome === "failed") continue;

    const trial = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${free.userId} FOR UPDATE`;
      // A plan bought since the email went out wins: leave the account alone.
      const others = await tx.subscription.count({
        where: { userId: free.userId, id: { not: free.id }, status: { in: [...LIVE_STATUSES] } },
      });
      if (others > 0) return null;
      const claimed = await tx.subscription.updateMany({
        where: { id: free.id, status: "ACTIVE" },
        data: { status: "CANCELED", canceledAt: now, restriction: "NONE", restrictedAt: null },
      });
      if (claimed.count === 0) return null;
      await tx.user.update({ where: { id: free.userId }, data: { trialUsedAt: now } });
      return tx.subscription.create({
        data: {
          userId: free.userId,
          planId: trialPlan.id,
          status: "TRIALING",
          billingCycle: "MONTHLY",
          trialStartsAt: now,
          trialEndsAt: endsAt,
          currentPeriodStart: now,
          currentPeriodEnd: endsAt,
          basePeriodStart: now,
          basePeriodEnd: endsAt,
        },
      });
    });
    if (!trial) continue;

    // The free row is no longer synced, so its period must not stay OPEN.
    await closeOpenPeriods({ prisma }, free.id, now);
    await reconcileRestriction(ctx, free.userId, now);
    await invalidateEntitlements(ctx, free.userId);
    // Sites the free plan's limit had made inactive come back with the trial.
    await reconcileSitesToLimit(ctx, free.userId, "PLAN_CHANGE");
    retired += 1;
    console.log(`[no-plan] legacy free account ${free.userId} moved to a ${trialPlan.code} trial until ${endsAt.toISOString()}`);
  }

  if (retired) console.log(`[no-plan] retired the free plan for ${retired} account(s)`);
  return retired;
};

export type NoPlanRunResult = { started: number; lockWarnings: number; deleteWarnings: number; accountsDeleted: number; sitesDeleted: number };

/**
 * One pass over every account without a plan: the "your plan ended" email,
 * the warning before the dashboard locks, the warnings before deletion, and
 * the deletion itself.
 *
 * Deletion removes the account's sites and their analytics, never the account:
 * the owner can still sign in and start again with a plan. It is guarded three
 * ways. The clock is the restriction's own timestamp, written once by the
 * restriction writer. A deletion warning must have been delivered at least
 * `minDaysBetweenWarningAndDelete` days earlier, so a mail outage postpones
 * deletion instead of making it silent. And the account's state is read again
 * immediately before each site goes, so a plan bought in the meantime wins.
 *
 * `purgeSite` removes a site's ClickHouse rows; it is passed in so this module
 * holds no process-wide connection (database tests import it).
 */
export type NoPlanDeps = EmailGate & {
  purgeSite: (siteId: string) => Promise<void>;
  /**
   * Whether the payment provider shows a payment from this customer since
   * `since`. A paid checkout whose webhook was lost leaves no local trace, so
   * the provider is asked before anything is deleted. A throw counts as "yes".
   */
  paidSince: (providerCustomerId: string, since: Date) => Promise<boolean>;
};

export const runNoPlanLifecycle = async (
  ctx: Deps,
  deps: NoPlanDeps,
  now = new Date(),
  scope?: NoPlanScope,
): Promise<NoPlanRunResult> => {
  const result: NoPlanRunResult = { started: 0, lockWarnings: 0, deleteWarnings: 0, accountsDeleted: 0, sitesDeleted: 0 };
  if (!freePlanRetired()) return result;
  if (!canEmail(deps)) {
    refuseWithoutEmail("the no-plan job");
    return result;
  }
  const { prisma } = ctx;

  const rows = await prisma.subscription.findMany({
    where: { ...userScope(scope), status: "ACTIVE", restriction: "NO_PLAN", plan: { isFree: true } },
    include: {
      plan: { select: { isFree: true } },
      user: {
        select: {
          id: true,
          email: true,
          name: true,
          emailVerifiedAt: true,
          providerCustomerId: true,
          websites: { select: { id: true, domain: true }, orderBy: { createdAt: "asc" } },
        },
      },
    },
  });

  for (const sub of rows) {
    try {
      // A signup that has not confirmed its address sits on the fallback row
      // until it does, then starts its trial. It never had a plan to lose and
      // cannot have sites, so there is nothing to say or to delete.
      if (!sub.user.emailVerifiedAt) continue;
      // Stamped under a retirement date that has since moved: not a no-plan
      // row any more. The restriction writer clears it within the hour.
      if (!isNoPlanRow(sub)) continue;

      const timeline = noPlanTimeline(sub.restrictedAt ?? sub.createdAt);
      const key = stretchKey(sub.id, timeline.since);
      const sites = sub.user.websites;

      const told = await prisma.billingNotification.findUnique({
        where: { subscriptionId_kind_scopeKey: { subscriptionId: sub.id, kind: "no_plan_started", scopeKey: key } },
        select: { id: true },
      });
      if (!told) {
        // What ended: the newest row before this one, a trial or a paid plan.
        const previous = await prisma.subscription.findFirst({
          where: { userId: sub.userId, id: { not: sub.id }, createdAt: { lte: sub.createdAt } },
          orderBy: { createdAt: "desc" },
          select: { trialEndsAt: true, providerSubscriptionId: true, plan: { select: { name: true, isFree: true } } },
        });
        const started = await notifyNoPlanStarted(ctx, sub, {
          endedPlanName: previous && !previous.plan.isFree ? previous.plan.name : null,
          wasTrial: Boolean(previous && previous.trialEndsAt && !previous.providerSubscriptionId),
        });
        if (started === "sent") result.started += 1;
      }

      // Nothing to lock or delete on an account with no sites.
      if (!sites.length) continue;

      const firstWarning = await prisma.billingNotification.findFirst({
        where: { subscriptionId: sub.id, kind: { in: DELETE_WARNING_KINDS }, scopeKey: key, delivered: true },
        orderBy: { sentAt: "asc" },
        select: { sentAt: true },
      });
      const minGapMs = config().minDaysBetweenWarningAndDelete * DAY;
      // The date deletion can actually happen: never before the scheduled day,
      // and never sooner after the first delivered warning than promised.
      const deleteAt = new Date(
        Math.max(timeline.deleteAt.getTime(), (firstWarning?.sentAt.getTime() ?? now.getTime()) + minGapMs),
      );

      if (now.getTime() < timeline.readOnlyUntil.getTime()) {
        const due = dueWarning([config().lockWarningDaysBefore], timeline.readOnlyUntil, now);
        if (due !== null) {
          const outcome = await notifyOnce(ctx, {
            subscriptionId: sub.id,
            kind: "no_plan_lock_warning",
            scopeKey: key,
            message: dashboardLockWarningEmail(sub.user.email, {
              name: sub.user.name,
              daysLeft: daysUntil(timeline.readOnlyUntil, now),
              readOnlyUntil: timeline.readOnlyUntil,
              deleteAt: timeline.deleteAt,
            }),
          });
          if (outcome === "sent") result.lockWarnings += 1;
        }
      }

      if (now.getTime() < deleteAt.getTime()) {
        // With no warning delivered yet `deleteAt` is at least the promised gap
        // away, so an overdue account gets its first warning here as well.
        const days = dueWarning(config().deleteWarningDaysBefore, deleteAt, now);
        if (days !== null) {
          const outcome = await notifyOnce(ctx, {
            subscriptionId: sub.id,
            kind: deleteWarningKind(days),
            scopeKey: key,
            message: dataDeletionWarningEmail(sub.user.email, {
              name: sub.user.name,
              daysLeft: daysUntil(deleteAt, now),
              deleteAt,
              sites: sites.map((s) => s.domain),
            }),
          });
          if (outcome === "sent") result.deleteWarnings += 1;
        }
        continue;
      }

      // Deletion is due. It needs a delivered warning old enough; `deleteAt`
      // above already includes that gap, so only its existence is left.
      if (!firstWarning) continue;

      // The provider's own record, once per account: money taken that no
      // webhook told us about must stop this, and so must not being able to ask.
      if (sub.user.providerCustomerId) {
        const paid = await deps.paidSince(sub.user.providerCustomerId, timeline.since).catch((err) => {
          console.error(`[no-plan] could not ask the provider about user ${sub.userId}; not deleting`, err);
          return true;
        });
        if (paid) {
          console.error(`[no-plan] ANOMALY user ${sub.userId} has no plan locally but the provider shows a payment since ${timeline.since.toISOString()}; nothing deleted`);
          continue;
        }
      }

      const deleted: string[] = [];
      for (const site of sites) {
        // Each site goes in its own transaction under the account's row lock,
        // the lock the subscription sync and the restriction writer hold, with
        // the account read again inside it: its only live row must still be
        // this one, still a no-plan row, with the same clock. A plan bought a
        // moment ago fails that, and then nothing more is deleted.
        const gone = await prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM users WHERE id = ${sub.userId} FOR UPDATE`;
          const live = await tx.subscription.findMany({
            where: { userId: sub.userId, status: { in: [...LIVE_STATUSES, "INCOMPLETE"] } },
            select: { id: true, status: true, createdAt: true, restriction: true, restrictedAt: true, providerSubscriptionId: true, plan: { select: { isFree: true } } },
          });
          const only = live.length === 1 ? live[0] : null;
          if (
            !only ||
            only.id !== sub.id ||
            only.providerSubscriptionId !== null ||
            only.restriction !== "NO_PLAN" ||
            only.restrictedAt?.getTime() !== sub.restrictedAt?.getTime() ||
            !isNoPlanRow(only)
          ) {
            return false;
          }
          await tx.website.delete({ where: { id: site.id } });
          return true;
        });
        if (!gone) break;

        await ctx.redis.del(`site:${site.id}`).catch(() => {});
        await deps.purgeSite(site.id).catch((err) => {
          console.error(`[no-plan] analytics cleanup failed for site ${site.id}`, err);
        });
        deleted.push(site.domain);
      }
      if (!deleted.length) continue;

      result.accountsDeleted += 1;
      result.sitesDeleted += deleted.length;
      console.log(`[no-plan] deleted ${deleted.length} site(s) of user ${sub.userId}, no plan since ${timeline.since.toISOString()}`);
      await notifyOnce(ctx, {
        subscriptionId: sub.id,
        kind: "no_plan_deleted",
        scopeKey: key,
        message: dataDeletedEmail(sub.user.email, { name: sub.user.name, sites: deleted }),
      });
    } catch (err) {
      console.error(`[no-plan] failed for subscription ${sub.id}:`, err);
    }
  }

  return result;
};
