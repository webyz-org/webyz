/**
 * The clock the subscription sync reads when its caller passes no `now`.
 *
 * `syncSubscription` decides from the current time whether a pending plan
 * change is due and which monthly usage window an annual plan is in. Most of
 * its callers (a plan change, a cancellation, a webhook) have no time of their
 * own to pass, so it reads the wall clock. Tests that pin a date for the fake
 * provider must pin this too, or they pass only until the wall clock crosses
 * the dates they were written around: ten of them failed from 5 Oct 2026 on
 * for exactly that reason.
 */
let override: (() => Date) | null = null;

/** Tests only: pin the clock; null follows the wall clock again. */
export const setSubscriptionClockForTests = (clock: (() => Date) | null) => {
  override = clock;
};

export const subscriptionNow = (): Date => (override ? override() : new Date());
