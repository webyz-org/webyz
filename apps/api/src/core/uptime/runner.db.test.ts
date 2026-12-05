/**
 * The uptime scheduler against Postgres, with a scripted probe and a stub
 * ClickHouse. Run with RUN_DB_TESTS=1. Every run is scoped to this test's own
 * site, so no other monitor in the database is touched, and no request leaves
 * the machine.
 */
import "dotenv/config";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../generated/prisma/client.js";
import type { AppContext } from "../../lib/context.js";
import { PLAN_CATALOG, planRowFromCatalog } from "../billing/catalog/index.js";
import { createMonitor, listMonitors, updateMonitor } from "./monitors.service.js";
import type { ProbeResult } from "./probe.js";
import { runUptimeChecks } from "./runner.service.js";

const RUN = process.env.RUN_DB_TESTS === "1" && Boolean(process.env.DATABASE_URL);
const skip = RUN ? false : "set RUN_DB_TESTS=1 with DATABASE_URL to run";

const marker = `uptime-${randomUUID().slice(0, 8)}`;
let prisma: PrismaClient;
let ctx: AppContext;
let userId = "";
let siteId = "";
const inserted: Record<string, unknown>[] = [];

const memoryRedis = () => {
  const store = new Map<string, string>();
  return {
    get: async (k: string) => store.get(k) ?? null,
    setex: async (k: string, _ttl: number, v: string) => (store.set(k, v), "OK"),
    del: async (...keys: string[]) => keys.reduce((n, k) => n + (store.delete(k) ? 1 : 0), 0),
  } as unknown as Redis;
};

const stubClickhouse = {
  insert: async ({ values }: { values: Record<string, unknown>[] }) => void inserted.push(...values),
  query: async () => ({ json: async () => [] }),
  command: async () => undefined,
} as never;

const up: ProbeResult = { ok: true, statusCode: 200, responseMs: 120, error: "" };
const down: ProbeResult = { ok: false, statusCode: 503, responseMs: 80, error: "HTTP 503" };

const minute = (n: number) => new Date(Date.parse("2026-12-05T10:00:00Z") + n * 60_000);
/** Makes the monitor due, whatever the last run scheduled. */
const makeDue = (at: Date) =>
  prisma.uptimeMonitor.updateMany({ where: { websiteId: siteId }, data: { nextCheckAt: at } });
const run = (at: Date, probe: ProbeResult, networkOk = true) =>
  runUptimeChecks(ctx, at, {
    scope: { websiteIds: [siteId] },
    probe: async () => probe,
    networkOk: async () => networkOk,
  });

before(async () => {
  if (!RUN) return;
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
  ctx = { prisma, redis: memoryRedis(), clickhouse: stubClickhouse };
  const free = PLAN_CATALOG.find((p) => p.code === "free")!;
  const row = planRowFromCatalog(free, 0);
  // The catalog's entitlements, so the uptime limits are the ones under test.
  await prisma.plan.upsert({ where: { code: "free" }, update: { entitlements: row.entitlements }, create: row });

  const user = await prisma.user.create({
    data: { name: marker, email: `${marker}@example.test`, provider: "google" },
  });
  userId = user.id;
  const site = await prisma.website.create({
    data: { name: marker, domain: `${marker}.example.test`, userId, timezone: "Asia/Kolkata" },
  });
  siteId = site.id;
});

after(async () => {
  if (!RUN) return;
  await prisma.user.deleteMany({ where: { email: `${marker}@example.test` } }).catch(() => {});
  await prisma.$disconnect();
});

test("create: the free plan allows one monitor, at five minutes or slower", { skip }, async () => {
  await assert.rejects(
    createMonitor(ctx, userId, siteId, { url: "https://example.com/", intervalSeconds: 60 }),
    /at most every 5 minutes/,
  );

  const monitor = await createMonitor(ctx, userId, siteId, {
    url: "https://example.com/health",
    recipients: ["ops@example.test"],
  });
  assert.equal(monitor.name, "example.com/health");
  assert.equal(monitor.intervalSeconds, 300);
  assert.equal(monitor.status, "PENDING");

  await assert.rejects(
    createMonitor(ctx, userId, siteId, { url: "https://example.com/other" }),
    (err: { code?: string }) => err.code === "UPTIME_MONITOR_LIMIT",
  );
  await assert.rejects(createMonitor(ctx, userId, siteId, { url: "http://127.0.0.1/" }), /not reachable|allows 1/);
});

test("a stranger can neither read nor change the monitors", { skip }, async () => {
  const other = await prisma.user.create({
    data: { name: `${marker} other`, email: `${marker}-other@example.test`, provider: "google" },
  });
  try {
    await assert.rejects(listMonitors(ctx, other.id, siteId), /Site not found/);
    await assert.rejects(createMonitor(ctx, other.id, siteId, { url: "https://example.com/" }), /Site not found/);
  } finally {
    await prisma.user.delete({ where: { id: other.id } });
  }
});

test("run: one failure is unconfirmed, the second opens an incident, a good check closes it", { skip }, async () => {
  inserted.length = 0;
  const id = (await prisma.uptimeMonitor.findFirstOrThrow({ where: { websiteId: siteId } })).id;
  const read = () => prisma.uptimeMonitor.findUniqueOrThrow({ where: { id } });

  await makeDue(minute(0));
  let result = await run(minute(0), up);
  assert.equal(result.checked, 1);
  assert.equal((await read()).status, "UP");
  // Healthy: next check one interval on (less the scheduling slack).
  assert.ok((await read()).nextCheckAt.getTime() > minute(4).getTime());

  // Not due yet: nothing runs.
  assert.equal((await run(minute(1), down)).due, 0);

  await makeDue(minute(5));
  result = await run(minute(5), down);
  assert.equal(result.wentDown, 0);
  let m = await read();
  assert.equal(m.status, "UP");
  assert.equal(m.consecutiveFailures, 1);
  assert.equal(m.lastResult, "down");
  // The confirming check comes a minute later, not a whole interval.
  assert.ok(m.nextCheckAt.getTime() <= minute(6).getTime());
  assert.equal(await prisma.uptimeIncident.count({ where: { monitorId: id } }), 0);

  result = await run(minute(6), down);
  assert.equal(result.wentDown, 1);
  assert.equal(result.emails, 1);
  m = await read();
  assert.equal(m.status, "DOWN");
  const incident = await prisma.uptimeIncident.findFirstOrThrow({ where: { monitorId: id } });
  // Dated from the first failed check, not from the confirmation.
  assert.ok(Math.abs(incident.startedAt.getTime() - minute(5).getTime()) < 5_000);
  assert.equal(incident.cause, "HTTP 503");
  assert.equal(incident.resolvedAt, null);

  // Still down: no second incident, no second email.
  await makeDue(minute(11));
  result = await run(minute(11), down);
  assert.equal(result.wentDown, 0);
  assert.equal(result.emails, 0);
  assert.equal(await prisma.uptimeIncident.count({ where: { monitorId: id } }), 1);

  await makeDue(minute(16));
  result = await run(minute(16), up);
  assert.equal(result.recovered, 1);
  assert.equal(result.emails, 1);
  m = await read();
  assert.equal(m.status, "UP");
  assert.equal(m.failingSince, null);
  const closed = await prisma.uptimeIncident.findFirstOrThrow({ where: { monitorId: id } });
  assert.ok(closed.resolvedAt);

  // One row per check that ran: up, down, down, down, up.
  assert.deepEqual(inserted.map((r) => r.result), ["up", "down", "down", "down", "up"]);
  assert.ok(inserted.every((r) => r.website_id === siteId && r.monitor_id === id));
});

test("run: when our own network is down, failures are discarded", { skip }, async () => {
  inserted.length = 0;
  const id = (await prisma.uptimeMonitor.findFirstOrThrow({ where: { websiteId: siteId } })).id;

  await makeDue(minute(30));
  const result = await run(minute(30), down, false);
  assert.equal(result.networkSuspect, true);
  assert.equal(result.checked, 0);
  assert.equal(inserted.length, 0);

  const m = await prisma.uptimeMonitor.findUniqueOrThrow({ where: { id } });
  assert.equal(m.status, "UP");
  assert.equal(m.consecutiveFailures, 0);
  // Retried in a minute.
  assert.ok(m.nextCheckAt.getTime() <= minute(31).getTime());
});

test("run: a monitor beyond the plan's allowance is parked, not checked", { skip }, async () => {
  inserted.length = 0;
  // Put a second monitor in directly, as a downgrade would leave it.
  const extra = await prisma.uptimeMonitor.create({
    data: { websiteId: siteId, name: "extra", url: "https://example.com/extra", intervalSeconds: 300 },
  });
  await makeDue(minute(40));

  const probed: string[] = [];
  const result = await runUptimeChecks(ctx, minute(40), {
    scope: { websiteIds: [siteId] },
    probe: async (url) => (probed.push(url), up),
  });
  assert.equal(result.overLimit, 1);
  assert.equal(result.checked, 1);
  assert.deepEqual(probed, ["https://example.com/health"]);

  const listed = await listMonitors(ctx, userId, siteId, minute(41));
  assert.equal(listed.monitors.find((m) => m.id === extra.id)?.overLimit, true);
  assert.equal(listed.allowance.limit, 1);
  assert.equal(listed.allowance.used, 2);

  await prisma.uptimeMonitor.delete({ where: { id: extra.id } });
});

test("pausing a down monitor closes its incident and resets it", { skip }, async () => {
  const id = (await prisma.uptimeMonitor.findFirstOrThrow({ where: { websiteId: siteId } })).id;
  await makeDue(minute(50));
  await run(minute(50), down);
  await makeDue(minute(51));
  await run(minute(51), down);
  assert.equal((await prisma.uptimeMonitor.findUniqueOrThrow({ where: { id } })).status, "DOWN");

  const paused = await updateMonitor(ctx, userId, siteId, id, { paused: true });
  assert.equal(paused.status, "PENDING");
  assert.equal(await prisma.uptimeIncident.count({ where: { monitorId: id, resolvedAt: null } }), 0);

  // Paused monitors are never due.
  await makeDue(minute(60));
  assert.equal((await run(minute(60), down)).due, 0);
});
