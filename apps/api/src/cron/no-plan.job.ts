import { runNoPlanLifecycle } from "../core/billing/no-plan/no-plan.service.js";
import { getBillingProvider, hasBillingProvider } from "../core/billing/provider/index.js";
import { purgeWebsiteAnalytics } from "../db/clickhouse/website.js";
import { clickhouse } from "../lib/clickhouse.js";
import prisma from "../lib/prisma.js";
import { redis } from "../lib/redis.js";

/** Hourly, only with FREE_PLAN=off: notices, warnings and deletion for accounts without a plan. */
export async function noPlanJob() {
  console.log("[cron] no-plan job");
  const result = await runNoPlanLifecycle(
    { prisma, redis },
    {
      purgeSite: (siteId) => purgeWebsiteAnalytics(clickhouse, siteId),
      // A customer known to the provider with no provider to ask is not a
      // state to delete in: treat it as paid.
      paidSince: async (customerId, since) => {
        if (!hasBillingProvider()) return true;
        const invoices = await getBillingProvider().listInvoices(customerId, 10);
        return invoices.some((i) => i.paidAt !== null && i.paidAt.getTime() >= since.getTime() && i.amountPaidCents > 0);
      },
    },
  );
  console.log(
    `[no-plan] ${result.started} notice(s), ${result.lockWarnings} lock warning(s), ` +
      `${result.deleteWarnings} deletion warning(s), ${result.sitesDeleted} site(s) of ${result.accountsDeleted} account(s) deleted`,
  );
}
