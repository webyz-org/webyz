/**
 * Provider connections and the sync against Postgres, with a scripted
 * provider and a stub ClickHouse. Run with RUN_DB_TESTS=1. Every sync is
 * scoped to this test's own site or connection, and no request leaves the
 * machine.
 */
import "dotenv/config";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../../generated/prisma/client.js";
import type { AppContext } from "../../../lib/context.js";
import {
  connectRevenueProvider,
  disconnectRevenueProvider,
  listRevenueConnections,
  syncRevenueProviderNow,
} from "./connections.service.js";
import { HISTORY_DAYS, OVERLAP_SECONDS, runRevenueSync, type PaymentRow } from "./sync.service.js";
import { ProviderError, type PaymentSource, type ProviderPayment } from "./types.js";

const RUN = process.env.RUN_DB_TESTS === "1" && Boolean(process.env.DATABASE_URL);
const skip = RUN ? false : "set RUN_DB_TESTS=1 with DATABASE_URL to run";

const marker = `revsync-${randomUUID().slice(0, 8)}`;
const KEY = `rk_test_${"k".repeat(28)}9xYz`;
let prisma: PrismaClient;
let ctx: AppContext;
let userId = "";
let siteId = "";

const inserted: PaymentRow[] = [];
const commands: string[] = [];
const store = new Map<string, string>();

const memoryRedis = {
  get: async (k: string) => store.get(k) ?? null,
  setex: async (k: string, _ttl: number, v: string) => (store.set(k, v), "OK"),
  set: async (k: string, v: string) => (store.has(k) ? null : (store.set(k, v), "OK")),
  del: async (...keys: string[]) => keys.reduce((n, k) => n + (store.delete(k) ? 1 : 0), 0),
} as unknown as Redis;

/** One session exists for the site; stored payments are whatever was inserted. */
const stubClickhouse = {
  insert: async ({ values }: { values: PaymentRow[] }) => void inserted.push(...values),
  query: async ({ query }: { query: string }) => ({
    json: async () =>
      query.includes("FROM sessions")
        ? [{ session_id: "visit-a", user_id: "visitor-a" }]
        : inserted.map((r) => ({ transaction_id: r.transaction_id, session_id: r.session_id, user_id: r.user_id })),
  }),
  command: async ({ query }: { query: string }) => void commands.push(query),
} as never;

/** A provider answering each window from `script`, recording what it was asked. */
const windows: Array<{ from: Date; to: Date }> = [];
let script: (from: Date, to: Date) => ProviderPayment[] = () => [];
let verifyError: ProviderError | null = null;
let seenKey = "";
const fake = (_provider: string, key: string): PaymentSource => {
  seenKey = key;
  return {
    verify: async () => {
      if (verifyError) throw verifyError;
      return { label: "Stripe (test mode)" };
    },
    list: async (from, to) => {
      windows.push({ from, to });
      return script(from, to);
    },
  };
};

const NOW = new Date("2026-12-08T12:00:00Z");
const connection = () => prisma.revenueConnection.findFirstOrThrow({ where: { websiteId: siteId } });

before(async () => {
  if (!RUN) return;
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
  ctx = { prisma, redis: memoryRedis, clickhouse: stubClickhouse };
  const user = await prisma.user.create({
    data: { name: marker, email: `${marker}@example.test`, provider: "google" },
  });
  userId = user.id;
  const site = await prisma.website.create({
    data: { name: marker, domain: `${marker}.example.test`, userId, timezone: "UTC" },
  });
  siteId = site.id;
});

after(async () => {
  if (!RUN) return;
  await prisma.user.deleteMany({ where: { email: { startsWith: marker } } }).catch(() => {});
  await prisma.$disconnect();
});

test("connect: a wrong or refused key stores nothing", { skip }, async () => {
  await assert.rejects(
    connectRevenueProvider(ctx, userId, siteId, { provider: "stripe", key: `pk_live_${"a".repeat(30)}` }, { sourceFor: fake }),
    (err: { code?: string }) => err.code === "REVENUE_KEY_INVALID",
  );
  await assert.rejects(
    connectRevenueProvider(ctx, userId, siteId, { provider: "square", key: KEY }, { sourceFor: fake }),
    (err: { code?: string }) => err.code === "REVENUE_PROVIDER_UNKNOWN",
  );
  verifyError = new ProviderError("refused", "auth");
  await assert.rejects(
    connectRevenueProvider(ctx, userId, siteId, { provider: "stripe", key: KEY }, { sourceFor: fake }),
    (err: { code?: string; statusCode?: number }) => err.code === "REVENUE_KEY_REFUSED" && err.statusCode === 400,
  );
  verifyError = new ProviderError("down", "unavailable");
  await assert.rejects(
    connectRevenueProvider(ctx, userId, siteId, { provider: "stripe", key: KEY }, { sourceFor: fake }),
    (err: { code?: string; statusCode?: number }) => err.code === "REVENUE_PROVIDER_UNAVAILABLE" && err.statusCode === 502,
  );
  verifyError = null;
  assert.equal(await prisma.revenueConnection.count({ where: { websiteId: siteId } }), 0);
});

test("a stranger can neither list, connect, sync nor disconnect", { skip }, async () => {
  const other = await prisma.user.create({
    data: { name: `${marker} other`, email: `${marker}-other@example.test`, provider: "google" },
  });
  const notFound = (err: { statusCode?: number }) => err.statusCode === 404;
  await assert.rejects(listRevenueConnections(ctx, other.id, siteId), notFound);
  await assert.rejects(
    connectRevenueProvider(ctx, other.id, siteId, { provider: "stripe", key: KEY }, { sourceFor: fake }),
    notFound,
  );
  await assert.rejects(syncRevenueProviderNow(ctx, other.id, siteId, "stripe", { sourceFor: fake }), notFound);
  await assert.rejects(disconnectRevenueProvider(ctx, other.id, siteId, "stripe"), notFound);
});

test("connect: the key is stored encrypted, never returned, and the first windows are read", { skip }, async () => {
  script = (from, to) => {
    const at = new Date("2026-11-20T10:00:00Z");
    if (at < from || at >= to) return [];
    return [
      { id: "ch_1", kind: "payment", at, amount: 49, currency: "USD", refs: ["pi_1"], sessionId: "visit-a", customerId: "cus_1" },
      { id: "ch_2", kind: "payment", at, amount: 20, currency: "USD", refs: [], sessionId: "forged", customerId: "cus_2" },
    ];
  };
  const result = await connectRevenueProvider(
    ctx, userId, siteId, { provider: "stripe", key: `  ${KEY}  ` }, { sourceFor: fake, background: false },
  );
  assert.equal(result.provider, "stripe");
  assert.equal(result.account, "Stripe (test mode)");
  assert.equal(result.keyHint, "9xYz");
  assert.ok(!JSON.stringify(result).includes(KEY));

  const row = await connection();
  assert.ok(row.secret.startsWith("enc:v1:"));
  assert.ok(!row.secret.includes(KEY));
  // The sync decrypted it back to exactly what was pasted, trimmed.
  assert.equal(seenKey, KEY);

  // Four windows from a year back, each re-reading the overlap before it.
  assert.equal(windows.length, 4);
  assert.equal(windows[1].from.getTime(), windows[0].to.getTime() - OVERLAP_SECONDS * 1000);
  assert.ok(row.syncedThrough && row.syncedThrough.getTime() === windows[3].to.getTime());
  assert.equal(row.failures, 0);

  const listed = await listRevenueConnections(ctx, userId, siteId);
  assert.equal(listed.connections.length, 1);
  assert.equal(listed.connections[0].status, "importing");
  assert.ok(!JSON.stringify(listed).includes("enc:v1:"));
  assert.deepEqual(listed.providers.map((p) => p.provider), ["stripe", "paddle"]);
});

test("sync: catches up to now over further runs, credits only real sessions, and is idempotent", { skip }, async () => {
  windows.length = 0;
  // Each run is claimed on lastSyncAt, so move the clock a schedule apart.
  for (let i = 0; i < 4; i++) {
    const outcomes = await runRevenueSync(ctx, {
      scope: { websiteIds: [siteId] },
      now: new Date(NOW.getTime() + i * 700_000),
      sourceFor: fake,
    });
    assert.equal(outcomes.length, 1);
    assert.equal(outcomes[0].ok, true);
  }
  const row = await connection();
  assert.ok(row.syncedThrough && row.syncedThrough.getTime() >= NOW.getTime());
  assert.ok(windows[0].from.getTime() < NOW.getTime() - (HISTORY_DAYS - 125) * 86_400_000);

  const byId = (id: string) => inserted.filter((r) => r.transaction_id === id);
  assert.ok(byId("ch_1").length >= 1);
  assert.ok(byId("ch_1").every((r) => r.session_id === "visit-a" && r.user_id === "visitor-a" && r.website_id === siteId));
  assert.ok(byId("ch_2").every((r) => r.session_id === "" && r.user_id.startsWith("c:")));
  // Re-read windows write the same key again; ReplacingMergeTree keeps one.
  assert.equal(new Set(byId("ch_1").map((r) => `${r.provider}:${r.transaction_id}:${r.revenue_amount}`)).size, 1);

  // Not due again until the interval has passed.
  const tooSoon = await runRevenueSync(ctx, {
    scope: { websiteIds: [siteId] },
    now: new Date(row.lastSyncAt!.getTime() + 60_000),
    sourceFor: fake,
  });
  assert.equal(tooSoon.length, 0);
  assert.equal((await listRevenueConnections(ctx, userId, siteId)).connections[0].status === "error", false);
});

test("sync: a failure keeps its place, tells the owner in plain words and backs off", { skip }, async () => {
  const before = await connection();
  script = () => {
    throw new ProviderError("The provider refused the key. Check that it is active and can read payments.", "auth");
  };
  const at = new Date(before.lastSyncAt!.getTime() + 700_000);
  const [outcome] = await runRevenueSync(ctx, { scope: { websiteIds: [siteId] }, now: at, sourceFor: fake });
  assert.equal(outcome.ok, false);

  let row = await connection();
  assert.equal(row.failures, 1);
  assert.match(row.lastError ?? "", /refused the key/);
  assert.equal(row.syncedThrough!.getTime(), before.syncedThrough!.getTime());
  assert.equal((await listRevenueConnections(ctx, userId, siteId)).connections[0].status, "error");

  // One failure doubles the wait: 15 minutes later is still too soon.
  const soon = await runRevenueSync(ctx, {
    scope: { websiteIds: [siteId] },
    now: new Date(at.getTime() + 900_000),
    sourceFor: fake,
  });
  assert.equal(soon.length, 0);

  // An unexpected error never reaches the owner's screen verbatim.
  script = () => {
    throw new Error(`request failed with Authorization: Bearer ${KEY}`);
  };
  await runRevenueSync(ctx, { scope: { websiteIds: [siteId] }, now: new Date(at.getTime() + 1_300_000), sourceFor: fake });
  row = await connection();
  assert.equal(row.failures, 2);
  assert.equal(row.lastError, "The sync failed unexpectedly.");

  // Sync now ignores the schedule, clears the error, and is throttled.
  script = () => [];
  const synced = await syncRevenueProviderNow(ctx, userId, siteId, "stripe", { sourceFor: fake });
  assert.equal(synced.error, null);
  assert.equal((await connection()).failures, 0);
  await assert.rejects(
    syncRevenueProviderNow(ctx, userId, siteId, "stripe", { sourceFor: fake }),
    (err: { code?: string }) => err.code === "REVENUE_SYNC_TOO_SOON",
  );
});

test("replacing the key keeps the place; disconnecting removes the key and the payments", { skip }, async () => {
  const before = await connection();
  await connectRevenueProvider(
    ctx, userId, siteId, { provider: "stripe", key: `rk_test_${"n".repeat(28)}AbCd` }, { sourceFor: fake, background: false },
  );
  const replaced = await connection();
  assert.equal(replaced.id, before.id);
  assert.equal(replaced.keyHint, "AbCd");
  assert.ok(replaced.syncedThrough!.getTime() >= before.syncedThrough!.getTime());

  store.set(`revenue:payments:${siteId}`, "1");
  assert.deepEqual(await disconnectRevenueProvider(ctx, userId, siteId, "stripe"), { disconnected: true });
  assert.equal(await prisma.revenueConnection.count({ where: { websiteId: siteId } }), 0);
  assert.ok(commands.some((q) => q.includes("ALTER TABLE payments DELETE")));
  assert.equal(store.has(`revenue:payments:${siteId}`), false);
  await assert.rejects(
    disconnectRevenueProvider(ctx, userId, siteId, "stripe"),
    (err: { code?: string }) => err.code === "REVENUE_CONNECTION_NOT_FOUND",
  );
});
