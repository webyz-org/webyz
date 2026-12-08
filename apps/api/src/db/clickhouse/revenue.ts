import { ClickHouseClient } from "@clickhouse/client";

import { AnalyticsFilters, buildEventsSessionRestriction } from "./filters.js";
import { BUCKET_FN, type Interval } from "./timeseries.js";

/**
 * Reads of the revenue columns on `events` (migration 015, core/revenue).
 *
 * Every amount is reported in one currency, the site's. A row normally
 * already holds its amount in that currency (converted when it arrived), and
 * `REVENUE_SQL` then multiplies by 1. A row in another currency, because no
 * rate was known that day or because the site's currency has changed since,
 * is converted here with today's rate, and a row whose currency has no rate
 * at all contributes nothing and is counted in `unconverted` so the dashboard
 * can say so rather than show a total that quietly leaves money out.
 */
export type RevenueScope = {
  /** The reporting currency, ISO 4217. */
  currency: string;
  /** Parallel arrays: one unit of `codes[i]` is `factors[i]` of `currency`. */
  codes: string[];
  factors: number[];
  /**
   * The site has payments synced from a provider (`payments`, migration 016):
   * reads add them to what its events reported. Off for every other site, so
   * they pay nothing for the second table.
   */
  payments?: boolean;
};

export const HAS_REVENUE_SQL = "revenue_currency != ''";

export const REVENUE_SQL =
  "toFloat64(revenue_amount) * transform(revenue_currency, {revCodes:Array(String)}, {revFactors:Array(Float64)}, toFloat64(0))";

/** Adds the two parameters `REVENUE_SQL` reads. */
export const revenueParams = (scope: RevenueScope, query_params: Record<string, unknown>): void => {
  query_params.revCodes = scope.codes;
  query_params.revFactors = scope.factors;
};

/**
 * The rows revenue is summed from, as a subquery over one window: custom
 * events that carry an amount and, when the site syncs a payment provider,
 * the provider's payments. A sale can arrive both ways (the confirmation
 * page fires an event, then the provider reports the charge); it is counted
 * once, as the provider's row, when the event's `order_id` is one of the
 * provider's ids for it. `is_sale` is 0 for money that came back without
 * being a sale (a won chargeback): it is revenue, never an order. Needs `websiteId`, `from`, `to` and the two revenue
 * parameters; `upperBound` overrides the window's end.
 */
export const revenueRowsSql = (scope: RevenueScope, upperBound = "fromUnixTimestamp({to:UInt32})"): string => {
  const events = `
        SELECT user_id, session_id, timestamp, event_name, revenue_amount, revenue_currency, 1 AS is_sale
        FROM events
        WHERE website_id = {websiteId:String}
          AND timestamp >= fromUnixTimestamp({from:UInt32})
          AND timestamp <  ${upperBound}
          AND event_type = 'event' AND ${HAS_REVENUE_SQL}`;
  if (!scope.payments) return `(${events}
      )`;
  return `(${events}
          AND (order_id = '' OR order_id NOT IN (
            SELECT arrayJoin(arrayPushBack(refs, transaction_id))
            FROM payments FINAL
            WHERE website_id = {websiteId:String}
          ))
        UNION ALL
        SELECT user_id, session_id, timestamp, '' AS event_name, revenue_amount, revenue_currency,
               kind != 'reversal' AS is_sale
        FROM payments FINAL
        WHERE website_id = {websiteId:String}
          AND timestamp >= fromUnixTimestamp({from:UInt32})
          AND timestamp <  ${upperBound}
      )`;
};

/**
 * The visits provider payments in the window are credited to. They can have
 * started long before it (a renewal, a trial that converted), so a session
 * filter over revenue admits them besides the window's own sessions.
 */
export const paidSessionsSql = (scope: RevenueScope): string | undefined =>
  scope.payments
    ? `SELECT session_id FROM payments
               WHERE website_id = {websiteId:String}
                 AND timestamp >= fromUnixTimestamp({from:UInt32})
                 AND timestamp <  fromUnixTimestamp({to:UInt32})
                 AND session_id != ''`
    : undefined;

export const roundMoney = (value: unknown): number => Math.round(Number(value || 0) * 100) / 100;

/** Whether a site has ever recorded revenue; decides if the dashboard shows money at all. */
export const hasRevenueQuery = async (clickhouse: ClickHouseClient, websiteId: string): Promise<boolean> => {
  const result = await clickhouse.query({
    query: `
      SELECT 1 AS seen
      FROM events
      WHERE website_id = {websiteId:String} AND ${HAS_REVENUE_SQL}
      LIMIT 1
    `,
    query_params: { websiteId },
    format: "JSONEachRow",
  });
  return (await result.json<{ seen: number }>()).length > 0;
};

/** Whether a provider sync has stored any payment for the site. */
export const hasPaymentsQuery = async (clickhouse: ClickHouseClient, websiteId: string): Promise<boolean> => {
  const result = await clickhouse.query({
    query: `SELECT 1 AS seen FROM payments WHERE website_id = {websiteId:String} LIMIT 1`,
    query_params: { websiteId },
    format: "JSONEachRow",
  });
  return (await result.json<{ seen: number }>()).length > 0;
};

export type RevenueTotals = {
  /** Net: sales less refunds. */
  revenue: number;
  /** Events with a positive amount. */
  orders: number;
  /** Positive amounts only, the numerator of the average order. */
  gross: number;
  /** Refunded, as a positive number. */
  refunds: number;
  /** Visitors with at least one positive amount. */
  buyers: number;
  /** Revenue events left out because their currency has no exchange rate. */
  unconverted: number;
  /** Net revenue of provider payments that no visit could be credited with. */
  unattributed: number;
};

const EMPTY_TOTALS: RevenueTotals = { revenue: 0, orders: 0, gross: 0, refunds: 0, buyers: 0, unconverted: 0, unattributed: 0 };

type Window = { websiteId: string; from: number; to: number; filters?: AnalyticsFilters };

/** Optional narrowing to one goal's events. */
type EventMatch = { eventName?: string | null };

export const revenueTotalsQuery = async (
  clickhouse: ClickHouseClient,
  input: Window & EventMatch,
  scope: RevenueScope,
): Promise<RevenueTotals> => {
  if (input.to <= input.from) return EMPTY_TOTALS;
  const query_params: Record<string, unknown> = {
    websiteId: input.websiteId,
    from: input.from,
    to: input.to,
  };
  revenueParams(scope, query_params);
  const restriction = buildEventsSessionRestriction(input.filters, query_params, undefined, paidSessionsSql(scope));
  let eventClause = "";
  if (input.eventName) {
    query_params.revEvent = input.eventName;
    eventClause = " AND event_name = {revEvent:String}";
  }

  const result = await clickhouse.query({
    query: `
      SELECT
        sum(value) AS revenue,
        countIf(value > 0 AND is_sale) AS orders,
        sumIf(value, value > 0 AND is_sale) AS gross,
        -sumIf(value, value < 0) AS refunds,
        uniqExactIf(user_id, value > 0 AND is_sale AND user_id != '') AS buyers,
        countIf(NOT has({revCodes:Array(String)}, revenue_currency)) AS unconverted,
        sumIf(value, session_id = '') AS unattributed
      FROM (
        SELECT user_id, session_id, revenue_currency, is_sale, ${REVENUE_SQL} AS value
        FROM ${revenueRowsSql(scope)}
        WHERE 1${eventClause}${restriction}
      )
    `,
    query_params,
    format: "JSONEachRow",
  });
  const row = (await result.json<Record<string, string>>())[0];
  if (!row) return EMPTY_TOTALS;
  return {
    revenue: roundMoney(row.revenue),
    orders: Number(row.orders),
    gross: roundMoney(row.gross),
    refunds: roundMoney(row.refunds),
    buyers: Number(row.buyers),
    unconverted: Number(row.unconverted),
    unattributed: roundMoney(row.unattributed),
  };
};

/** Net revenue per bucket, cut in the site's timezone by the event's own time. */
export const revenueTimeseriesQuery = async (
  clickhouse: ClickHouseClient,
  input: Window & EventMatch & { interval: Interval; timezone: string },
  scope: RevenueScope,
): Promise<{ t: string; value: number }[]> => {
  const query_params: Record<string, unknown> = {
    websiteId: input.websiteId,
    from: input.from,
    to: input.to,
    timezone: input.timezone,
  };
  revenueParams(scope, query_params);
  const restriction = buildEventsSessionRestriction(input.filters, query_params, undefined, paidSessionsSql(scope));
  let eventClause = "";
  if (input.eventName) {
    query_params.revEvent = input.eventName;
    eventClause = " AND event_name = {revEvent:String}";
  }
  const bucketFn = BUCKET_FN[input.interval] ?? "toStartOfHour";

  const result = await clickhouse.query({
    query: `
      SELECT
        formatDateTime(${bucketFn}(toTimeZone(timestamp, {timezone:String})), '%Y-%m-%d %H:%i:00') AS t,
        sum(${REVENUE_SQL}) AS value
      FROM ${revenueRowsSql(scope)}
      WHERE 1${eventClause}${restriction}
      GROUP BY t
      ORDER BY t ASC
    `,
    query_params,
    format: "JSONEachRow",
  });
  const rows = await result.json<{ t: string; value: string }>();
  return rows.map((row) => ({ t: row.t, value: roundMoney(row.value) }));
};

/** Net revenue and paid orders per custom event name. */
export const revenueByEventQuery = async (
  clickhouse: ClickHouseClient,
  input: Window & { eventNames?: string[] },
  scope: RevenueScope,
): Promise<Map<string, { revenue: number; orders: number }>> => {
  if (input.eventNames && input.eventNames.length === 0) return new Map();
  const query_params: Record<string, unknown> = {
    websiteId: input.websiteId,
    from: input.from,
    to: input.to,
  };
  revenueParams(scope, query_params);
  const restriction = buildEventsSessionRestriction(input.filters, query_params);
  let namesClause = "";
  if (input.eventNames) {
    query_params.revEvents = input.eventNames;
    namesClause = " AND event_name IN ({revEvents:Array(String)})";
  }

  const result = await clickhouse.query({
    query: `
      SELECT event_name AS name, sum(value) AS revenue, countIf(value > 0) AS orders
      FROM (
        SELECT event_name, ${REVENUE_SQL} AS value
        FROM events
        WHERE website_id = {websiteId:String}
          AND timestamp >= fromUnixTimestamp({from:UInt32})
          AND timestamp <  fromUnixTimestamp({to:UInt32})
          AND event_type = 'event' AND ${HAS_REVENUE_SQL}${namesClause}${restriction}
      )
      GROUP BY name
    `,
    query_params,
    format: "JSONEachRow",
  });
  const rows = await result.json<{ name: string; revenue: string; orders: string }>();
  return new Map(rows.map((row) => [row.name, { revenue: roundMoney(row.revenue), orders: Number(row.orders) }]));
};

/**
 * Removes a provider's payments from a site (a disconnect). A mutation, so
 * the rows go shortly after this resolves; `mutations_sync` waits for it on
 * this replica, which keeps a disconnect followed by a reconnect in order.
 */
export const deletePaymentsQuery = async (clickhouse: ClickHouseClient, websiteId: string, provider: string) => {
  await clickhouse.command({
    query: `ALTER TABLE payments DELETE WHERE website_id = {websiteId:String} AND provider = {provider:String} SETTINGS mutations_sync = 1`,
    query_params: { websiteId, provider },
  });
};

/**
 * Per provider over the last `days`: how many payments arrived and how many
 * were credited to a visit. The settings page shows it so a site that has
 * not wired the visit's id into its checkout can see that it has not.
 */
export const paymentAttributionQuery = async (
  clickhouse: ClickHouseClient,
  websiteId: string,
  days: number,
): Promise<Map<string, { payments: number; attributed: number }>> => {
  const result = await clickhouse.query({
    query: `
      SELECT provider, count() AS payments, countIf(session_id != '') AS attributed
      FROM payments FINAL
      WHERE website_id = {websiteId:String} AND kind = 'payment'
        AND timestamp >= now() - toIntervalDay({days:UInt16})
      GROUP BY provider
    `,
    query_params: { websiteId, days },
    format: "JSONEachRow",
  });
  const rows = await result.json<{ provider: string; payments: string; attributed: string }>();
  return new Map(rows.map((r) => [r.provider, { payments: Number(r.payments), attributed: Number(r.attributed) }]));
};
