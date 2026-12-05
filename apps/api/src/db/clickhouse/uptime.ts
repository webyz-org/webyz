import { ClickHouseClient } from "@clickhouse/client";

/** Raw SQL for `uptime_checks` (migration 014). Times are Unix seconds, `to` exclusive. */

export type UptimeCheckRow = {
  website_id: string;
  monitor_id: string;
  /** Unix seconds. */
  timestamp: number;
  result: "up" | "degraded" | "down";
  status_code: number;
  response_ms: number;
  error: string;
};

/** One insert for a whole scheduler tick. */
export const insertUptimeChecks = async (clickhouse: ClickHouseClient, rows: UptimeCheckRow[]) => {
  if (!rows.length) return;
  await clickhouse.insert({ table: "uptime_checks", values: rows, format: "JSONEachRow" });
};

export type UptimeSummaryRow = {
  monitor_id: string;
  checks: number;
  down: number;
  degraded: number;
  /** Over checks that got an answer; null when none did. */
  avg_ms: number | null;
  p95_ms: number | null;
};

const SUMMARY_COLUMNS = `
  toUInt32(count()) AS checks,
  toUInt32(countIf(result = 'down')) AS down,
  toUInt32(countIf(result = 'degraded')) AS degraded,
  if(countIf(result != 'down') = 0, NULL, round(avgIf(response_ms, result != 'down'))) AS avg_ms,
  if(countIf(result != 'down') = 0, NULL, round(quantileIf(0.95)(response_ms, result != 'down'))) AS p95_ms
`;

/** Totals per monitor of a site over a window; `monitorId` narrows to one. */
export const uptimeSummaryQuery = async (
  clickhouse: ClickHouseClient,
  input: { websiteId: string; monitorId?: string; from: number; to: number },
): Promise<UptimeSummaryRow[]> => {
  const result = await clickhouse.query({
    query: `
      SELECT monitor_id, ${SUMMARY_COLUMNS}
      FROM uptime_checks
      WHERE website_id = {websiteId:String}
        ${input.monitorId ? "AND monitor_id = {monitorId:String}" : ""}
        AND timestamp >= toDateTime({from:UInt32})
        AND timestamp < toDateTime({to:UInt32})
      GROUP BY monitor_id
    `,
    query_params: { websiteId: input.websiteId, monitorId: input.monitorId ?? "", from: input.from, to: input.to },
    format: "JSONEachRow",
  });
  return result.json<UptimeSummaryRow>();
};

export type UptimeDayRow = { day: string; checks: number; down: number; degraded: number };

/** Checks per local day (the site's timezone), for the daily bars. */
export const uptimeDailyQuery = async (
  clickhouse: ClickHouseClient,
  input: { websiteId: string; monitorId: string; from: number; to: number; timezone: string },
): Promise<UptimeDayRow[]> => {
  const result = await clickhouse.query({
    query: `
      SELECT
        toString(toDate(timestamp, {timezone:String})) AS day,
        toUInt32(count()) AS checks,
        toUInt32(countIf(result = 'down')) AS down,
        toUInt32(countIf(result = 'degraded')) AS degraded
      FROM uptime_checks
      WHERE website_id = {websiteId:String}
        AND monitor_id = {monitorId:String}
        AND timestamp >= toDateTime({from:UInt32})
        AND timestamp < toDateTime({to:UInt32})
      GROUP BY day
      ORDER BY day ASC
    `,
    query_params: input,
    format: "JSONEachRow",
  });
  return result.json<UptimeDayRow>();
};

export type UptimeSeriesRow = { t: number; checks: number; down: number; avg_ms: number | null; p95_ms: number | null };

/** Response time per bucket of `bucketSeconds`, for the chart. */
export const uptimeSeriesQuery = async (
  clickhouse: ClickHouseClient,
  input: { websiteId: string; monitorId: string; from: number; to: number; bucketSeconds: number },
): Promise<UptimeSeriesRow[]> => {
  const result = await clickhouse.query({
    query: `
      SELECT
        toUInt32(intDiv(toUnixTimestamp(timestamp), {bucketSeconds:UInt32}) * {bucketSeconds:UInt32}) AS t,
        toUInt32(count()) AS checks,
        toUInt32(countIf(result = 'down')) AS down,
        if(countIf(result != 'down') = 0, NULL, round(avgIf(response_ms, result != 'down'))) AS avg_ms,
        if(countIf(result != 'down') = 0, NULL, round(quantileIf(0.95)(response_ms, result != 'down'))) AS p95_ms
      FROM uptime_checks
      WHERE website_id = {websiteId:String}
        AND monitor_id = {monitorId:String}
        AND timestamp >= toDateTime({from:UInt32})
        AND timestamp < toDateTime({to:UInt32})
      GROUP BY t
      ORDER BY t ASC
    `,
    query_params: input,
    format: "JSONEachRow",
  });
  return result.json<UptimeSeriesRow>();
};

/** Removes a deleted monitor's history. A mutation: asynchronous in ClickHouse. */
export const deleteUptimeChecks = async (clickhouse: ClickHouseClient, websiteId: string, monitorId: string) => {
  await clickhouse.command({
    query: `ALTER TABLE webyz_analytics.uptime_checks DELETE WHERE website_id = {websiteId:String} AND monitor_id = {monitorId:String}`,
    query_params: { websiteId, monitorId },
  });
};
