import { FRONTEND_URL, UPTIME_CANARY_URLS } from "../../config/env.js";
import { insertUptimeChecks, type UptimeCheckRow } from "../../db/clickhouse/uptime.js";
import type { AppContext } from "../../lib/context.js";
import { getEntitlements, getLimit } from "../billing/entitlements/entitlement.service.js";
import { sendEmail } from "../email/email.service.js";
import { monitorDownEmail, monitorRecoveredEmail } from "../email/templates/index.js";
import { minIntervalSeconds, runnableMonitorIds } from "./monitors.service.js";
import { probeUrl, type ProbeMethod, type ProbeResult } from "./probe.js";
import { applyCheck, classifyCheck, formatDuration, nextCheckDelaySeconds } from "./state.js";

/**
 * The uptime scheduler: one tick of the minute `uptime-checks` job.
 *
 * It takes the monitors whose time has come, checks them a few at a time,
 * moves each through the state machine (state.ts), opens or closes an
 * incident on a transition, emails the monitor's recipients, and writes one
 * `uptime_checks` row per check.
 *
 * Checks run from this one server. That is a real limit and it is handled
 * rather than hidden: a failure is only believed once a second check a minute
 * later agrees (the monitor's `failureThreshold`), and when a tick sees
 * failures it first asks a couple of well-known hosts (`UPTIME_CANARY_URLS`).
 * If none of those answers, the fault is our network, not the customers'
 * sites: the failures are thrown away, nothing is recorded against anyone
 * and nobody is emailed.
 */

/** Monitors taken per tick. With `CONCURRENCY` and the launch deadline this bounds a tick. */
const BATCH = 300;
const CONCURRENCY = 25;
/** No new check starts this long after the tick began; the rest run next tick. */
const LAUNCH_DEADLINE_MS = 40_000;
/** How long a taken monitor is hidden from the next tick while its check is in flight. */
const CLAIM_SECONDS = 120;
/** Where an over-limit monitor is parked so it does not fill every tick's batch. */
const OVER_LIMIT_PARK_SECONDS = 3_600;
const CANARY_TIMEOUT_MS = 5_000;
/**
 * Half a tick. Ticks are a minute apart but their phase moves when the API
 * restarts, so a monitor can be up to a tick short of due; with half a tick of
 * slack a check lands within 30 seconds of its interval either way, where a
 * few seconds of slack let a restart push one check a whole minute late.
 */
const SCHEDULE_SLACK_MS = 30_000;

export type Probe = (url: string, options: { method: ProbeMethod; timeoutMs: number }) => Promise<ProbeResult>;

export type RunUptimeOptions = {
  /** Restricts the run. Database tests MUST pass it, or they check every monitor in the dev database. */
  scope?: { websiteIds?: string[] };
  probe?: Probe;
  /** Resolves true when our own network can reach the internet. */
  networkOk?: () => Promise<boolean>;
};

export type RunUptimeResult = {
  due: number;
  checked: number;
  failed: number;
  wentDown: number;
  recovered: number;
  emails: number;
  overLimit: number;
  deferred: number;
  /** True when failures were discarded because the canaries failed too. */
  networkSuspect: boolean;
  errors: number;
};

const canariesAnswer = async (probe: Probe): Promise<boolean> => {
  if (!UPTIME_CANARY_URLS.length) return true;
  const results = await Promise.all(
    UPTIME_CANARY_URLS.map((url) => probe(url, { method: "GET", timeoutMs: CANARY_TIMEOUT_MS }).catch(() => null)),
  );
  // Any response at all, even an error status, proves the network path works.
  return results.some((r) => r !== null && r.statusCode > 0);
};

const localTime = (date: Date, timezone: string) => {
  try {
    // The offset, not the zone id: a site can carry a legacy id such as
    // Asia/Calcutta, and "GMT+5:30" reads the same to everyone.
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone,
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZoneName: "short",
    }).formatToParts(date);
    const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    return `${part("day")} ${part("month")} ${part("year")}, ${part("hour")}:${part("minute")} (${part("timeZoneName")})`;
  } catch {
    return date.toISOString();
  }
};

/** Runs `tasks` at most `limit` at a time, stopping new starts after `deadline`. Returns how many never started. */
const pool = async <T>(items: T[], limit: number, deadline: number, run: (item: T) => Promise<void>) => {
  let next = 0;
  let skipped = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      if (Date.now() > deadline) {
        skipped += 1;
        continue;
      }
      await run(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return skipped;
};

export const runUptimeChecks = async (
  ctx: AppContext,
  now: Date = new Date(),
  options: RunUptimeOptions = {},
): Promise<RunUptimeResult> => {
  const probe = options.probe ?? probeUrl;
  const result: RunUptimeResult = {
    due: 0,
    checked: 0,
    failed: 0,
    wentDown: 0,
    recovered: 0,
    emails: 0,
    overLimit: 0,
    deferred: 0,
    networkSuspect: false,
    errors: 0,
  };

  const due = await ctx.prisma.uptimeMonitor.findMany({
    where: {
      paused: false,
      nextCheckAt: { lte: now },
      website: {
        isActive: true,
        ...(options.scope?.websiteIds ? { id: { in: options.scope.websiteIds } } : {}),
      },
    },
    orderBy: { nextCheckAt: "asc" },
    take: BATCH,
    include: { website: { select: { id: true, domain: true, userId: true, timezone: true } } },
  });
  result.due = due.length;
  if (!due.length) return result;

  // What each owner's plan allows: how many monitors run, and how often.
  const plans = new Map<string, { floorSeconds: number; runnable: Set<string> | null }>();
  for (const ownerId of new Set(due.map((m) => m.website.userId))) {
    const { entitlements } = await getEntitlements(ctx, ownerId);
    const limit = getLimit(entitlements, "uptime_monitors");
    const total = await ctx.prisma.uptimeMonitor.count({ where: { website: { userId: ownerId } } });
    plans.set(ownerId, {
      floorSeconds: minIntervalSeconds(getLimit(entitlements, "uptime_checks_per_hour")),
      runnable: total > limit ? await runnableMonitorIds(ctx, ownerId, limit) : null,
    });
  }

  const parked = due.filter((m) => plans.get(m.website.userId)!.runnable?.has(m.id) === false);
  const toCheck = due.filter((m) => !parked.includes(m));
  result.overLimit = parked.length;

  if (parked.length) {
    await ctx.prisma.uptimeMonitor.updateMany({
      where: { id: { in: parked.map((m) => m.id) } },
      data: { nextCheckAt: new Date(now.getTime() + OVER_LIMIT_PARK_SECONDS * 1000) },
    });
  }
  if (!toCheck.length) return result;

  // Claim before probing: a check can outlive the tick, and the next tick (or
  // another instance) must not pick the same monitor up meanwhile.
  await ctx.prisma.uptimeMonitor.updateMany({
    where: { id: { in: toCheck.map((m) => m.id) } },
    data: { nextCheckAt: new Date(now.getTime() + CLAIM_SECONDS * 1000) },
  });

  // Check times follow the tick's clock (`now`), advanced by real elapsed
  // time, so a run with an injected `now` is consistent with itself.
  const tickStarted = Date.now();
  const outcomes: { monitor: (typeof toCheck)[number]; at: Date; probe: ProbeResult }[] = [];
  result.deferred = await pool(toCheck, CONCURRENCY, Date.now() + LAUNCH_DEADLINE_MS, async (monitor) => {
    const at = new Date(now.getTime() + (Date.now() - tickStarted));
    try {
      const outcome = await probe(monitor.url, {
        method: monitor.method === "HEAD" ? "HEAD" : "GET",
        timeoutMs: monitor.timeoutMs,
      });
      outcomes.push({ monitor, at, probe: outcome });
    } catch {
      // probeUrl never throws; an injected probe might.
      outcomes.push({ monitor, at, probe: { ok: false, statusCode: 0, responseMs: 0, error: "Connection failed" } });
    }
  });

  const anyFailure = outcomes.some((o) => !o.probe.ok);
  if (anyFailure) {
    const networkOk = await (options.networkOk ?? (() => canariesAnswer(probe)))().catch(() => true);
    if (!networkOk) {
      result.networkSuspect = true;
      const failed = outcomes.filter((o) => !o.probe.ok);
      // Try them again in a minute; record nothing against them now.
      await ctx.prisma.uptimeMonitor.updateMany({
        where: { id: { in: failed.map((o) => o.monitor.id) } },
        data: { nextCheckAt: new Date(now.getTime() + 60_000) },
      });
      console.error(`[uptime] ${failed.length} check(s) failed and no canary answered: treating as our own network, nothing recorded`);
    }
  }

  const rows: UptimeCheckRow[] = [];

  for (const { monitor, at, probe: outcome } of outcomes) {
    if (result.networkSuspect && !outcome.ok) continue;

    try {
      const check = classifyCheck(outcome, monitor.degradedMs);
      const next = applyCheck(
        { status: monitor.status, consecutiveFailures: monitor.consecutiveFailures, failingSince: monitor.failingSince },
        check,
        monitor.failureThreshold,
        at,
      );
      const interval = Math.max(monitor.intervalSeconds, plans.get(monitor.website.userId)!.floorSeconds);

      result.checked += 1;
      if (check === "down") result.failed += 1;
      rows.push({
        website_id: monitor.websiteId,
        monitor_id: monitor.id,
        timestamp: Math.floor(at.getTime() / 1000),
        result: check,
        status_code: outcome.statusCode,
        response_ms: outcome.responseMs,
        error: outcome.error,
      });

      // Guarded by `paused` and `url`: an edit made while the check was in
      // flight wins, and its reset state is not overwritten by a stale result.
      const { count } = await ctx.prisma.uptimeMonitor.updateMany({
        where: { id: monitor.id, paused: false, url: monitor.url },
        data: {
          status: next.status,
          consecutiveFailures: next.consecutiveFailures,
          failingSince: next.failingSince,
          lastCheckedAt: at,
          lastResult: check,
          lastStatusCode: outcome.statusCode || null,
          lastResponseMs: outcome.responseMs,
          lastError: outcome.error || null,
          // From the tick's own start, less the slack: counted from the
          // moment the check ran, a one-minute monitor would be a few
          // milliseconds short of due at the next tick and wait a second minute.
          nextCheckAt: new Date(now.getTime() + nextCheckDelaySeconds(next, interval) * 1000 - SCHEDULE_SLACK_MS),
        },
      });
      if (!count || !next.transition) continue;

      const domain = monitor.website.domain;
      const uptimeUrl = `${FRONTEND_URL}/sites/${encodeURIComponent(domain)}/uptime?monitor=${monitor.id}`;

      if (next.transition === "went_down") {
        result.wentDown += 1;
        const startedAt = next.failingSince ?? at;
        await ctx.prisma.uptimeIncident.create({
          data: { monitorId: monitor.id, startedAt, cause: outcome.error || "Down", statusCode: outcome.statusCode || null },
        });
        for (const to of monitor.recipients) {
          const sent = await sendEmail(
            monitorDownEmail(to, {
              name: monitor.name,
              url: monitor.url,
              domain,
              cause: outcome.error || "Down",
              since: localTime(startedAt, monitor.website.timezone),
              uptimeUrl,
            }),
          );
          if (sent) result.emails += 1;
        }
      } else {
        result.recovered += 1;
        await ctx.prisma.uptimeIncident.updateMany({
          where: { monitorId: monitor.id, resolvedAt: null },
          data: { resolvedAt: at },
        });
        const duration = formatDuration(at.getTime() - (monitor.failingSince ?? at).getTime());
        for (const to of monitor.recipients) {
          const sent = await sendEmail(
            monitorRecoveredEmail(to, { name: monitor.name, url: monitor.url, domain, duration, uptimeUrl }),
          );
          if (sent) result.emails += 1;
        }
      }
    } catch (err) {
      result.errors += 1;
      console.error(`[uptime] ${monitor.url} failed:`, err instanceof Error ? err.message : err);
    }
  }

  await insertUptimeChecks(ctx.clickhouse, rows).catch((err) => {
    result.errors += 1;
    console.error("[uptime] could not record checks:", err instanceof Error ? err.message : err);
  });

  return result;
};
