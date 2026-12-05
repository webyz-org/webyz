import { currentNoPlanPolicy, isNoPlanRow, noPlanTimeline, type NoPlanPolicy } from "../no-plan/no-plan.js";

/**
 * The one place a subscription's raw fields become "what can this account do".
 *
 * Provider lifecycle statuses (ACTIVE, TRIALING, PAST_DUE, ...) stay on the row
 * as the provider reports them. Everything else in the app asks this module
 * and never compares statuses itself.
 */

export type AccessState =
  /** Active on the free plan. Ingest on until the free quota. */
  | "FREE"
  /** Inside a free trial of a paid plan. */
  | "TRIAL"
  /** Paying, in good standing. */
  | "PAID"
  /** A payment failed; dashboards open, ingest on, until graceEndsAt. */
  | "GRACE"
  /** Ingest is off for the reason in `restriction`. Dashboards stay readable. */
  | "RESTRICTED"
  /** Subscription is over. A free one should replace it. */
  | "ENDED"
  /**
   * The free plan is retired and the account has no plan. Ingest is off;
   * dashboards are readable until `readOnlyUntil`, then locked; the sites are
   * deleted at `deleteAt`.
   */
  | "NO_PLAN";

export type RestrictionReason =
  | "NONE"
  | "FREE_QUOTA"
  | "SPEND_CAP"
  | "PAYMENT_FAILED"
  | "TRIAL_ENDED"
  | "NO_PLAN";

export type SubscriptionSnapshot = {
  status:
    | "ACTIVE"
    | "CANCELED"
    | "PAST_DUE"
    | "TRIALING"
    | "INCOMPLETE"
    | "UNPAID";
  restriction: RestrictionReason;
  trialEndsAt: Date | null;
  graceEndsAt: Date | null;
  providerSubscriptionId: string | null;
  plan: { isFree: boolean };
  /** Needed for the no-plan clock; a caller that omits them never sees NO_PLAN timing. */
  restrictedAt?: Date | null;
  createdAt?: Date;
};

export type Access = {
  state: AccessState;
  /** True when the tracker may write events for this account's sites. */
  ingestAllowed: boolean;
  /** True when the account's dashboards may be viewed. False only once a no-plan account's read-only period is over. */
  dashboardAllowed: boolean;
  /** Set for RESTRICTED and GRACE so the UI can explain itself. */
  reason: RestrictionReason | "PAYMENT_GRACE" | null;
  /** When the current GRACE or TRIAL window ends, if it has one. */
  until: Date | null;
  /** NO_PLAN only: when the dashboard locks and when the sites are deleted. */
  readOnlyUntil: Date | null;
  deleteAt: Date | null;
};

export const deriveAccess = (
  sub: SubscriptionSnapshot | null,
  now: Date = new Date(),
  policy: NoPlanPolicy = currentNoPlanPolicy(),
): Access => {
  // No live subscription at all. The backfill job will create a free one; until
  // then behave as free so nothing is blocked for lack of a row.
  if (!sub) return access("FREE", true, null, null);

  // No plan: the row is a fallback row under a retired free plan, whether or
  // not the writer has stamped it yet (it runs within the hour). The clock
  // starts when the restriction was written and not a moment earlier: an
  // unstamped row may be months old, and its age is not time without a plan.
  // A NO_PLAN left on a row after the plan was switched back on means nothing
  // until the writer clears it.
  const isNoPlan =
    sub.createdAt === undefined
      ? policy.retired && sub.restriction === "NO_PLAN"
      : isNoPlanRow({ ...sub, createdAt: sub.createdAt }, policy);
  if (isNoPlan) {
    const since = sub.restriction === "NO_PLAN" && sub.restrictedAt ? sub.restrictedAt : now;
    const { readOnlyUntil, deleteAt } = noPlanTimeline(since);
    return {
      state: "NO_PLAN",
      ingestAllowed: false,
      dashboardAllowed: now.getTime() < readOnlyUntil.getTime(),
      reason: "NO_PLAN",
      until: null,
      readOnlyUntil,
      deleteAt,
    };
  }

  if (sub.restriction !== "NONE" && sub.restriction !== "NO_PLAN") {
    return access("RESTRICTED", false, sub.restriction, null);
  }

  switch (sub.status) {
    case "CANCELED":
    case "INCOMPLETE":
      return access("ENDED", false, null, null);

    case "UNPAID":
      // The provider has stopped retrying but kept the subscription. For an annual
      // customer this can be a failed monthly overage invoice; the prepaid
      // year is not revoked. Ingest stops, dashboards stay, until paid.
      return access("RESTRICTED", false, "PAYMENT_FAILED", null);

    case "PAST_DUE": {
      // Grace is bounded. Once it lapses the enforcement job sets
      // restriction=PAYMENT_FAILED; until it does, stay in GRACE but say so.
      const until = sub.graceEndsAt;
      return access("GRACE", true, "PAYMENT_GRACE", until);
    }

    case "TRIALING": {
      // A local trial has no provider subscription and a trial end date. A provider
      // trial (not used today) would carry a subscription id; treat it as paid.
      if (!sub.providerSubscriptionId && sub.trialEndsAt && sub.trialEndsAt > now) {
        return access("TRIAL", true, null, sub.trialEndsAt);
      }
      if (!sub.providerSubscriptionId) {
        // Past its end date but not yet expired by the job. Still a trial, the
        // job will move it to Free within the hour. Do not block early.
        return access("TRIAL", true, null, sub.trialEndsAt);
      }
      return access("PAID", true, null, null);
    }

    case "ACTIVE":
      return sub.plan.isFree
        ? access("FREE", true, null, null)
        : access("PAID", true, null, null);
  }
};

const access = (
  state: AccessState,
  ingestAllowed: boolean,
  reason: Access["reason"],
  until: Date | null,
): Access => ({ state, ingestAllowed, dashboardAllowed: true, reason, until, readOnlyUntil: null, deleteAt: null });

/** True when a status still grants the plan's entitlements. */
export const isLiveStatus = (status: SubscriptionSnapshot["status"]) =>
  status === "ACTIVE" || status === "TRIALING" || status === "PAST_DUE";
