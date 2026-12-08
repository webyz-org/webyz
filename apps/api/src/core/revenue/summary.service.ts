import type { AppContext } from "../../lib/context.js";
import type { AnalyticsFilters } from "../../db/clickhouse/filters.js";
import { revenueTotalsQuery, roundMoney, type RevenueScope, type RevenueTotals } from "../../db/clickhouse/revenue.js";

/**
 * The money of a window, next to the same figures for the window before it.
 *
 * `average_order` is over paid orders (positive amounts), so a refund lowers
 * revenue without making the average order look smaller than any order was.
 * `per_visitor` is net revenue over the window's unique visitors, the number
 * that compares two traffic sources fairly.
 */
export type RevenueSummary = {
  currency: string;
  revenue: number;
  orders: number;
  average_order: number;
  per_visitor: number;
  refunds: number;
  buyers: number;
  /** Revenue events not in the total because their currency has no exchange rate. */
  unconverted: number;
  /** Net revenue of synced provider payments that no visit could be credited with. */
  unattributed: number;
  previous: { revenue: number; orders: number; average_order: number; per_visitor: number };
  change: number;
};

export const percentChange = (current: number, previous: number): number => {
  if (previous === 0 && current === 0) return 0;
  if (previous <= 0) return 100;
  return Math.round(((current - previous) / previous) * 100);
};

const ratio = (numerator: number, denominator: number) => (denominator > 0 ? roundMoney(numerator / denominator) : 0);

export const summarize = (
  scope: RevenueScope,
  current: RevenueTotals,
  previous: RevenueTotals,
  visitors: { current: number; previous: number },
): RevenueSummary => ({
  currency: scope.currency,
  revenue: current.revenue,
  orders: current.orders,
  average_order: ratio(current.gross, current.orders),
  per_visitor: ratio(current.revenue, visitors.current),
  refunds: current.refunds,
  buyers: current.buyers,
  unconverted: current.unconverted,
  unattributed: current.unattributed,
  previous: {
    revenue: previous.revenue,
    orders: previous.orders,
    average_order: ratio(previous.gross, previous.orders),
    per_visitor: ratio(previous.revenue, visitors.previous),
  },
  change: percentChange(current.revenue, previous.revenue),
});

export const getRevenueSummary = async (
  { clickhouse }: Pick<AppContext, "clickhouse">,
  input: {
    websiteId: string;
    from: number;
    to: number;
    compareFrom: number;
    compareTo: number;
    filters?: AnalyticsFilters;
    /** Narrows to one custom event (a goal's). */
    eventName?: string | null;
    visitors: { current: number; previous: number };
  },
  scope: RevenueScope,
): Promise<RevenueSummary> => {
  const window = { websiteId: input.websiteId, filters: input.filters, eventName: input.eventName };
  const [current, previous] = await Promise.all([
    revenueTotalsQuery(clickhouse, { ...window, from: input.from, to: input.to }, scope),
    revenueTotalsQuery(clickhouse, { ...window, from: input.compareFrom, to: input.compareTo }, scope),
  ]);
  return summarize(scope, current, previous, input.visitors);
};
