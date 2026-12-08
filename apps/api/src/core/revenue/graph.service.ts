import type { AppContext } from "../../lib/context.js";
import type { AnalyticsFilters } from "../../db/clickhouse/filters.js";
import type { Interval } from "../../db/clickhouse/timeseries.js";
import { revenueTimeseriesQuery, type RevenueScope } from "../../db/clickhouse/revenue.js";
import { bucketLabels, validateInterval } from "../analytics/main-graph.service.js";

/**
 * The main graph's `revenue` metric: net revenue per bucket, in the shape
 * `getMainGraph` returns so the dashboard plots it like any other metric.
 * Buckets follow the time of each sale, not the start of its visit.
 */
export const getRevenueGraph = async (
  { clickhouse }: Pick<AppContext, "clickhouse">,
  input: {
    websiteId: string;
    from: number;
    to: number;
    interval: Interval;
    timezone: string;
    filters?: AnalyticsFilters;
  },
  scope: RevenueScope | null,
) => {
  const interval = validateInterval(input.interval, input.from, input.to);
  const rows = scope ? await revenueTimeseriesQuery(clickhouse, { ...input, interval }, scope) : [];
  const byBucket = new Map(rows.map((row) => [row.t, row.value]));
  const labels = bucketLabels(input.from, input.to, interval, input.timezone);
  return {
    labels,
    plot: labels.map((label) => byBucket.get(label) ?? 0),
    metric: "revenue",
    interval,
    timezone: input.timezone,
    ...(scope && { currency: scope.currency }),
  };
};
