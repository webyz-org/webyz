import { retireLegacyFreeAccounts } from "../core/billing/no-plan/no-plan.service.js";
import { expireTrials, sendTrialReminders } from "../core/billing/trial/trial.service.js";
import prisma from "../lib/prisma.js";
import { redis } from "../lib/redis.js";

/** Hourly: move ended trials to the fallback row (Free, or no plan once the free plan is retired) and send reminders once. */
export async function trialsJob() {
  console.log("[cron] trials job");
  const ctx = { prisma, redis };
  // Before expiry, so an account the free plan's retirement just moved to a
  // trial is never looked at as an expired one in the same run.
  const retired = await retireLegacyFreeAccounts(ctx);
  const expired = await expireTrials(ctx);
  const reminded = await sendTrialReminders(ctx);
  console.log(`[trials] ${expired} expired, ${reminded} reminder(s) sent` + (retired ? `, ${retired} legacy free account(s) moved to a trial` : ""));
}
