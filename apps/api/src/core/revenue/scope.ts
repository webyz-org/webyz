import type { AppContext } from "../../lib/context.js";
import { hasPaymentsQuery, hasRevenueQuery, type RevenueScope } from "../../db/clickhouse/revenue.js";
import { getRates, multipliersTo } from "./rates.js";

/**
 * Whether a read may show money, and in which currency.
 *
 * Two gates. A site that has never recorded revenue gets no revenue fields
 * at all, so nothing changes for the sites that do not use the feature and no
 * extra query runs for them: the answer is remembered in Redis, briefly while
 * it is "no" (the first sale should show up soon) and for a day once it is
 * "yes" (it never goes back). And a shared dashboard shows money only when
 * the owner turned that on (`websites.revenue_public`), because a public
 * link is for traffic by default and takings are not traffic.
 */
const SEEN_PREFIX = "revenue:seen:";
const PAYMENTS_PREFIX = "revenue:payments:";
const SEEN_TTL = 24 * 60 * 60;
const UNSEEN_TTL = 5 * 60;

export const siteHasRevenue = async (
  { clickhouse, redis }: Pick<AppContext, "clickhouse" | "redis">,
  websiteId: string,
): Promise<boolean> => {
  const key = `${SEEN_PREFIX}${websiteId}`;
  const cached = await redis.get(key).catch(() => null);
  if (cached === "1") return true;
  if (cached === "0") return false;
  const seen = await hasRevenueQuery(clickhouse, websiteId);
  await redis.setex(key, seen ? SEEN_TTL : UNSEEN_TTL, seen ? "1" : "0").catch(() => {});
  return seen;
};

/** Whether a provider sync has stored payments for the site; same caching as above. */
export const siteHasPayments = async (
  { clickhouse, redis }: Pick<AppContext, "clickhouse" | "redis">,
  websiteId: string,
): Promise<boolean> => {
  const key = `${PAYMENTS_PREFIX}${websiteId}`;
  const cached = await redis.get(key).catch(() => null);
  if (cached === "1") return true;
  if (cached === "0") return false;
  const seen = await hasPaymentsQuery(clickhouse, websiteId);
  await redis.setex(key, seen ? SEEN_TTL : UNSEEN_TTL, seen ? "1" : "0").catch(() => {});
  return seen;
};

/** Forgets both answers, so a first sync or a disconnect shows at once. */
export const forgetRevenueSeen = async ({ redis }: Pick<AppContext, "redis">, websiteId: string): Promise<void> => {
  await redis.del(`${SEEN_PREFIX}${websiteId}`, `${PAYMENTS_PREFIX}${websiteId}`).catch(() => {});
};

export const revenueScopeFor = async (
  ctx: Pick<AppContext, "clickhouse" | "redis">,
  site: { id: string; currency: string; revenuePublic: boolean },
  role: string | null | undefined,
): Promise<RevenueScope | null> => {
  if (role === "public" && !site.revenuePublic) return null;
  const [events, payments] = await Promise.all([siteHasRevenue(ctx, site.id), siteHasPayments(ctx, site.id)]);
  if (!events && !payments) return null;
  return { currency: site.currency, ...multipliersTo(await getRates(), site.currency), payments };
};

/** What a response says about the money in it. */
export const revenueMeta = (scope: RevenueScope | null) =>
  scope ? { revenue: { currency: scope.currency } } : {};
