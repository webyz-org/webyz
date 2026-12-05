import { badRequest, notFound } from "../../errors/http-errors.js";
import { uptimeMonitorLimit } from "../../errors/domain-errors.js";
import {
  deleteUptimeChecks,
  uptimeDailyQuery,
  uptimeSeriesQuery,
  uptimeSummaryQuery,
  type UptimeSummaryRow,
} from "../../db/clickhouse/uptime.js";
import type { AppContext } from "../../lib/context.js";
import { getEntitlements, getLimit } from "../billing/entitlements/entitlement.service.js";
import { MAX_RECIPIENTS, normalizeRecipients } from "../notifications/recipients.js";
import { getAccessibleWebsite, getManagedWebsite } from "../website/website.service.js";
import { checkTarget } from "./safe-address.js";

/**
 * Uptime monitors: configuration, plan limits and the reads behind the
 * Uptime page. The checking itself is runner.service.ts.
 *
 * Monitors belong to a site, but the allowance is the site owner's and is
 * counted across all the owner's sites, the way events are. Reading needs any
 * access to the site; changing needs the owner or an ADMIN member.
 */

export const INTERVALS_SECONDS = [60, 300, 600, 900, 1800, 3600, 21_600, 43_200, 86_400] as const;
export const MIN_TIMEOUT_MS = 1_000;
export const MAX_TIMEOUT_MS = 30_000;
export const DEFAULT_TIMEOUT_MS = 10_000;
export const MIN_DEGRADED_MS = 100;
export const MAX_FAILURE_THRESHOLD = 10;
export const MAX_URL_LENGTH = 2_000;
export const MAX_NAME_LENGTH = 80;
/** The daily bars cover this many days, today included. */
export const HISTORY_DAYS = 90;

export const RANGES = {
  "24h": { seconds: 86_400, bucketSeconds: 900 },
  "7d": { seconds: 7 * 86_400, bucketSeconds: 3_600 },
  "30d": { seconds: 30 * 86_400, bucketSeconds: 6 * 3_600 },
  "90d": { seconds: 90 * 86_400, bucketSeconds: 86_400 },
} as const;
export type UptimeRange = keyof typeof RANGES;

export type MonitorInput = {
  name?: unknown;
  url?: unknown;
  method?: unknown;
  intervalSeconds?: unknown;
  timeoutMs?: unknown;
  degradedMs?: unknown;
  failureThreshold?: unknown;
  recipients?: unknown;
  paused?: unknown;
};

/** The shortest interval a plan's `uptime_checks_per_hour` allows, in seconds. */
export const minIntervalSeconds = (checksPerHour: number) => Math.ceil(3_600 / Math.max(1, checksPerHour));

/**
 * Uptime as a percentage of checks that were not down, floored to two
 * decimals so a single failed check never rounds up to 100. Null without checks.
 */
export const uptimePercent = (checks: number, down: number): number | null =>
  checks > 0 ? Math.floor(((checks - down) / checks) * 10_000) / 100 : null;

const integer = (value: unknown, label: string, min: number, max: number): number => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw badRequest(`${label} must be a whole number between ${min} and ${max}`);
  }
  return n;
};

const recipientList = (input: unknown): string[] => {
  if (Array.isArray(input) && input.every((r) => typeof r === "string" && !r.trim())) return [];
  return normalizeRecipients(input);
};

/**
 * Validates the fields present in `input` and returns them normalised. Pure
 * apart from throwing 400s; `floorSeconds` is the plan's shortest interval.
 */
export const validateMonitorInput = (input: MonitorInput, floorSeconds: number) => {
  const out: {
    name?: string;
    url?: string;
    method?: "GET" | "HEAD";
    intervalSeconds?: number;
    timeoutMs?: number;
    degradedMs?: number | null;
    failureThreshold?: number;
    recipients?: string[];
    paused?: boolean;
  } = {};

  if (input.url !== undefined) {
    const raw = typeof input.url === "string" ? input.url.trim() : "";
    if (!raw || raw.length > MAX_URL_LENGTH) throw badRequest("Enter the URL to monitor");
    const target = checkTarget(raw);
    if (!target.ok) throw badRequest(target.reason);
    // Stored without a fragment: it is never sent, so it would only mislead.
    target.url.hash = "";
    out.url = target.url.toString();
  }

  if (input.name !== undefined) {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (name.length > MAX_NAME_LENGTH) throw badRequest(`The name can be at most ${MAX_NAME_LENGTH} characters`);
    if (name) out.name = name;
  }

  if (input.method !== undefined) {
    if (input.method !== "GET" && input.method !== "HEAD") throw badRequest("method must be GET or HEAD");
    out.method = input.method;
  }

  if (input.intervalSeconds !== undefined) {
    const interval = Number(input.intervalSeconds);
    if (!(INTERVALS_SECONDS as readonly number[]).includes(interval)) {
      throw badRequest(`intervalSeconds must be one of ${INTERVALS_SECONDS.join(", ")}`);
    }
    if (interval < floorSeconds) {
      throw badRequest(`Your plan checks at most every ${Math.round(floorSeconds / 60)} minutes. Upgrade to check more often.`);
    }
    out.intervalSeconds = interval;
  }

  if (input.timeoutMs !== undefined) {
    out.timeoutMs = integer(input.timeoutMs, "timeoutMs", MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
  }

  if (input.degradedMs !== undefined) {
    out.degradedMs =
      input.degradedMs === null ? null : integer(input.degradedMs, "degradedMs", MIN_DEGRADED_MS, MAX_TIMEOUT_MS);
  }

  if (input.failureThreshold !== undefined) {
    out.failureThreshold = integer(input.failureThreshold, "failureThreshold", 1, MAX_FAILURE_THRESHOLD);
  }

  if (input.recipients !== undefined) out.recipients = recipientList(input.recipients);

  if (input.paused !== undefined) {
    if (typeof input.paused !== "boolean") throw badRequest("paused must be true or false");
    out.paused = input.paused;
  }

  return out;
};

/** "example.com/health" from a monitor URL, the default name. */
export const defaultMonitorName = (url: string): string => {
  const u = new URL(url);
  const path = u.pathname === "/" ? "" : u.pathname;
  return `${u.hostname}${path}`.slice(0, MAX_NAME_LENGTH);
};

type Ctx = Pick<AppContext, "prisma" | "redis">;

/** The owner's allowance and how much of it is used, across all their sites. */
export const monitorAllowance = async (ctx: Ctx, ownerId: string) => {
  const [{ planName, entitlements }, used] = await Promise.all([
    getEntitlements(ctx, ownerId),
    ctx.prisma.uptimeMonitor.count({ where: { website: { userId: ownerId } } }),
  ]);
  return {
    planName,
    limit: getLimit(entitlements, "uptime_monitors"),
    used,
    minIntervalSeconds: minIntervalSeconds(getLimit(entitlements, "uptime_checks_per_hour")),
  };
};

/**
 * The monitors an owner's plan currently runs: the oldest `limit`. After a
 * downgrade the rest are kept, shown as over the limit and not checked, so
 * nothing is deleted and an upgrade brings them straight back.
 */
export const runnableMonitorIds = async (ctx: Pick<AppContext, "prisma">, ownerId: string, limit: number) => {
  const rows = await ctx.prisma.uptimeMonitor.findMany({
    where: { website: { userId: ownerId } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: Math.max(0, limit),
    select: { id: true },
  });
  return new Set(rows.map((r) => r.id));
};

const monitorSelect = {
  id: true,
  websiteId: true,
  name: true,
  url: true,
  method: true,
  intervalSeconds: true,
  timeoutMs: true,
  degradedMs: true,
  failureThreshold: true,
  recipients: true,
  paused: true,
  status: true,
  failingSince: true,
  lastCheckedAt: true,
  lastResult: true,
  lastStatusCode: true,
  lastResponseMs: true,
  lastError: true,
  createdAt: true,
  updatedAt: true,
} as const;

const nowSeconds = (now: Date) => Math.floor(now.getTime() / 1000);

export const listMonitors = async (ctx: AppContext, userId: string, siteId: string, now: Date = new Date()) => {
  const site = await getAccessibleWebsite(ctx, userId, siteId);
  const to = nowSeconds(now) + 1;

  const [monitors, allowance, day, month] = await Promise.all([
    ctx.prisma.uptimeMonitor.findMany({
      where: { websiteId: siteId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: monitorSelect,
    }),
    monitorAllowance(ctx, site.userId),
    uptimeSummaryQuery(ctx.clickhouse, { websiteId: siteId, from: to - 86_400, to }),
    uptimeSummaryQuery(ctx.clickhouse, { websiteId: siteId, from: to - 30 * 86_400, to }),
  ]);

  const runnable =
    allowance.used > allowance.limit ? await runnableMonitorIds(ctx, site.userId, allowance.limit) : null;
  const byId = (rows: UptimeSummaryRow[]) => new Map(rows.map((r) => [r.monitor_id, r]));
  const dayById = byId(day);
  const monthById = byId(month);

  return {
    monitors: monitors.map((m) => {
      const d = dayById.get(m.id);
      const mo = monthById.get(m.id);
      return {
        ...m,
        /** Not checked because the owner's plan allows fewer monitors than exist. */
        overLimit: runnable ? !runnable.has(m.id) : false,
        effectiveIntervalSeconds: Math.max(m.intervalSeconds, allowance.minIntervalSeconds),
        uptime24h: d ? uptimePercent(d.checks, d.down) : null,
        uptime30d: mo ? uptimePercent(mo.checks, mo.down) : null,
        avgMs24h: d?.avg_ms ?? null,
      };
    }),
    allowance,
    options: { intervals: INTERVALS_SECONDS, maxRecipients: MAX_RECIPIENTS },
  };
};

export const createMonitor = async (ctx: AppContext, userId: string, siteId: string, input: MonitorInput) => {
  const site = await getManagedWebsite(ctx, userId, siteId);
  const allowance = await monitorAllowance(ctx, site.userId);
  if (allowance.used >= allowance.limit) throw uptimeMonitorLimit(allowance);

  const fields = validateMonitorInput(input, allowance.minIntervalSeconds);
  if (!fields.url) throw badRequest("Enter the URL to monitor");

  const timeoutMs = fields.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (fields.degradedMs && fields.degradedMs >= timeoutMs) {
    throw badRequest("The slow threshold must be below the timeout");
  }

  return ctx.prisma.uptimeMonitor.create({
    data: {
      websiteId: siteId,
      url: fields.url,
      name: fields.name ?? defaultMonitorName(fields.url),
      method: fields.method ?? "GET",
      intervalSeconds: fields.intervalSeconds ?? Math.max(300, allowance.minIntervalSeconds),
      timeoutMs,
      degradedMs: fields.degradedMs ?? null,
      failureThreshold: fields.failureThreshold ?? 2,
      recipients: fields.recipients ?? [],
      paused: fields.paused ?? false,
    },
    select: monitorSelect,
  });
};

const findMonitor = async (ctx: Pick<AppContext, "prisma">, siteId: string, monitorId: string) => {
  const monitor = await ctx.prisma.uptimeMonitor.findFirst({ where: { id: monitorId, websiteId: siteId } });
  if (!monitor) throw notFound("Monitor not found");
  return monitor;
};

export const updateMonitor = async (
  ctx: AppContext,
  userId: string,
  siteId: string,
  monitorId: string,
  input: MonitorInput,
) => {
  const site = await getManagedWebsite(ctx, userId, siteId);
  const existing = await findMonitor(ctx, siteId, monitorId);
  const allowance = await monitorAllowance(ctx, site.userId);
  const fields = validateMonitorInput(input, allowance.minIntervalSeconds);

  const timeoutMs = fields.timeoutMs ?? existing.timeoutMs;
  const degradedMs = fields.degradedMs === undefined ? existing.degradedMs : fields.degradedMs;
  if (degradedMs && degradedMs >= timeoutMs) throw badRequest("The slow threshold must be below the timeout");

  // A different target, or a resume, starts from a clean slate and is checked
  // at the next tick; the old URL's failures say nothing about the new one.
  const retargeted = fields.url !== undefined && fields.url !== existing.url;
  const resumed = fields.paused === false && existing.paused;
  const paused = fields.paused === true && !existing.paused;
  const reset = retargeted || resumed || paused;

  const updated = await ctx.prisma.uptimeMonitor.update({
    where: { id: monitorId },
    data: {
      ...fields,
      ...(reset
        ? {
            status: "PENDING" as const,
            consecutiveFailures: 0,
            failingSince: null,
            lastResult: null,
            lastStatusCode: null,
            lastResponseMs: null,
            lastError: null,
            nextCheckAt: new Date(),
          }
        : {}),
    },
    select: monitorSelect,
  });

  // An outage that can no longer be observed ends here rather than staying open for ever.
  if (reset && existing.status === "DOWN") {
    await ctx.prisma.uptimeIncident.updateMany({
      where: { monitorId, resolvedAt: null },
      data: { resolvedAt: new Date() },
    });
  }

  return updated;
};

export const deleteMonitor = async (ctx: AppContext, userId: string, siteId: string, monitorId: string) => {
  await getManagedWebsite(ctx, userId, siteId);
  await findMonitor(ctx, siteId, monitorId);
  await ctx.prisma.uptimeMonitor.delete({ where: { id: monitorId } });
  // History goes with it. Best effort: orphan rows are unreachable and expire with the table's TTL.
  await deleteUptimeChecks(ctx.clickhouse, siteId, monitorId).catch((err) =>
    console.error("[uptime] could not delete check history:", err instanceof Error ? err.message : err),
  );
  return { deleted: true };
};

/** The last `days` local dates in `timezone`, oldest first, as YYYY-MM-DD. */
export const localDays = (now: Date, timezone: string, days: number): string[] => {
  const format = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" });
  const [y, m, d] = format.format(now).split("-").map(Number);
  // Calendar arithmetic on the local date itself, so DST changes cannot skip or repeat a day.
  return Array.from({ length: days }, (_, i) =>
    new Date(Date.UTC(y, m - 1, d - (days - 1 - i))).toISOString().slice(0, 10),
  );
};

export const getMonitorDetail = async (
  ctx: AppContext,
  userId: string,
  siteId: string,
  monitorId: string,
  range: UptimeRange,
  now: Date = new Date(),
) => {
  const site = await getAccessibleWebsite(ctx, userId, siteId);
  const monitor = await ctx.prisma.uptimeMonitor.findFirst({
    where: { id: monitorId, websiteId: siteId },
    select: monitorSelect,
  });
  if (!monitor) throw notFound("Monitor not found");

  const to = nowSeconds(now) + 1;
  const { seconds, bucketSeconds } = RANGES[range];
  const from = to - seconds;
  // One extra day of slack: the first local day can begin before `now - 90 days` in UTC.
  const historyFrom = to - (HISTORY_DAYS + 1) * 86_400;

  const [summaryRows, dayRows, series, incidents] = await Promise.all([
    uptimeSummaryQuery(ctx.clickhouse, { websiteId: siteId, monitorId, from, to }),
    uptimeDailyQuery(ctx.clickhouse, { websiteId: siteId, monitorId, from: historyFrom, to, timezone: site.timezone }),
    uptimeSeriesQuery(ctx.clickhouse, { websiteId: siteId, monitorId, from, to, bucketSeconds }),
    ctx.prisma.uptimeIncident.findMany({
      where: { monitorId },
      orderBy: { startedAt: "desc" },
      take: 50,
      select: { id: true, startedAt: true, resolvedAt: true, cause: true, statusCode: true },
    }),
  ]);

  const summary = summaryRows[0];
  const dayByDate = new Map(dayRows.map((r) => [r.day, r]));
  const incidentsInRange = incidents.filter((i) => i.startedAt.getTime() >= from * 1000).length;

  return {
    monitor,
    range,
    summary: {
      checks: summary?.checks ?? 0,
      down: summary?.down ?? 0,
      degraded: summary?.degraded ?? 0,
      uptime: summary ? uptimePercent(summary.checks, summary.down) : null,
      avgMs: summary?.avg_ms ?? null,
      p95Ms: summary?.p95_ms ?? null,
      incidents: incidentsInRange,
    },
    days: localDays(now, site.timezone, HISTORY_DAYS).map((day) => {
      const row = dayByDate.get(day);
      return {
        day,
        checks: row?.checks ?? 0,
        down: row?.down ?? 0,
        degraded: row?.degraded ?? 0,
        uptime: row ? uptimePercent(row.checks, row.down) : null,
      };
    }),
    series: series.map((s) => ({ t: s.t, checks: s.checks, down: s.down, avgMs: s.avg_ms, p95Ms: s.p95_ms })),
    bucketSeconds,
    incidents,
  };
};
