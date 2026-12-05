import { FREE_PLAN_RETIRED, FREE_PLAN_RETIRED_AT } from "../../../config/env.js";
import { BILLING_CONFIG } from "../catalog/billing.config.js";

/**
 * "No plan": the state of an account once the free plan is retired and its
 * trial or paid plan has ended. Pure rules only; the writers live in
 * no-plan.service.ts and state/restriction.service.ts.
 *
 * The fallback row is still the `plans` row with `isFree`: every flow that
 * ends a plan (trial expiry, cancellation, the hourly backfill) already lands
 * there. What changes is what that row means. With the free plan on, it is a
 * small free allowance (and stays so on a self-hosted install). With it
 * retired, the row grants nothing: collection is off, and the clock below runs.
 *
 *   day 0                 collection stops (restriction NO_PLAN)
 *   day 0 .. readOnly     dashboards and exports readable
 *   readOnly .. delete    dashboards locked, data kept
 *   delete                sites and their analytics deleted, account kept
 */

const DAY = 86_400_000;

export type NoPlanPolicy = { retired: boolean; freeRetiredAt: Date };

let override: Partial<NoPlanPolicy> | null = null;
/**
 * Tests only: pin the switch and, optionally, the retirement date; null
 * follows the environment and the catalog again.
 */
export const setNoPlanPolicyForTests = (value: Partial<NoPlanPolicy> | null) => {
  override = value;
};

/** Whether the free plan is retired on this server. */
export const freePlanRetired = () => override?.retired ?? FREE_PLAN_RETIRED;

export const currentNoPlanPolicy = (): NoPlanPolicy => ({
  retired: freePlanRetired(),
  // Unset only while the plan is not retired (the server refuses to boot
  // otherwise), where it is never consulted; the far future keeps every row
  // "legacy" if something asks anyway.
  freeRetiredAt: override?.freeRetiredAt ?? FREE_PLAN_RETIRED_AT ?? new Date(8.64e15),
});

/** What follows the end of a plan, for the previews and emails that describe it: null while the free plan is on. */
export const noPlanAfterwards = () =>
  freePlanRetired()
    ? { readOnlyDays: BILLING_CONFIG.noPlan.readOnlyDays, deleteAfterDays: BILLING_CONFIG.noPlan.deleteAfterDays }
    : null;

type Row = { status: string; createdAt: Date; plan: { isFree: boolean } };

/**
 * A live free row that grants nothing. A free row from before the retirement
 * date is a legacy free account, which keeps its allowance until the
 * retirement step has given it notice and a trial.
 */
export const isNoPlanRow = (sub: Row, policy: NoPlanPolicy = currentNoPlanPolicy()) =>
  policy.retired && sub.plan.isFree && sub.status === "ACTIVE" && sub.createdAt.getTime() >= policy.freeRetiredAt.getTime();

/** A free row the retirement step still has to move to a trial. */
export const isLegacyFreeRow = (sub: Row, policy: NoPlanPolicy = currentNoPlanPolicy()) =>
  policy.retired && sub.plan.isFree && sub.status === "ACTIVE" && sub.createdAt.getTime() < policy.freeRetiredAt.getTime();

export type NoPlanTimeline = { since: Date; readOnlyUntil: Date; deleteAt: Date };

export const noPlanTimeline = (since: Date): NoPlanTimeline => ({
  since,
  readOnlyUntil: new Date(since.getTime() + BILLING_CONFIG.noPlan.readOnlyDays * DAY),
  deleteAt: new Date(since.getTime() + BILLING_CONFIG.noPlan.deleteAfterDays * DAY),
});

export type NoPlanPhase = "READ_ONLY" | "LOCKED" | "DELETE_DUE";

export const noPlanPhase = (timeline: NoPlanTimeline, now: Date): NoPlanPhase =>
  now.getTime() >= timeline.deleteAt.getTime()
    ? "DELETE_DUE"
    : now.getTime() >= timeline.readOnlyUntil.getTime()
      ? "LOCKED"
      : "READ_ONLY";

/** Whole days until `at`, never negative; "in 3 days" for anything from 2 days and a second to 3 days. */
export const daysUntil = (at: Date, now: Date) => Math.max(0, Math.ceil((at.getTime() - now.getTime()) / DAY));

/**
 * The warning that is due now, if any: the most urgent threshold already
 * reached, so an account first seen one day before deletion gets the one day
 * warning and not the seven day one as well.
 */
export const dueWarning = (daysBefore: readonly number[], at: Date, now: Date): number | null => {
  if (now.getTime() >= at.getTime()) return null;
  const left = daysUntil(at, now);
  return [...daysBefore].sort((a, b) => a - b).find((d) => left <= d) ?? null;
};
