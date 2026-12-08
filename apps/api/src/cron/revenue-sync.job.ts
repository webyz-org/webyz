import { runRevenueSync } from "../core/revenue/providers/sync.service.js";
import { clickhouse } from "../lib/clickhouse.js";
import prisma from "../lib/prisma.js";
import { redis } from "../lib/redis.js";

/** Every 10 minutes: pull new payments and refunds from connected providers. */
export async function revenueSyncJob() {
  const outcomes = await runRevenueSync({ prisma, clickhouse, redis });
  const failed = outcomes.filter((o) => !o.ok).length;
  const rows = outcomes.reduce((sum, o) => sum + o.rows, 0);
  if (rows || failed) console.log(`[revenue-sync] ${outcomes.length} connection(s), ${rows} row(s), ${failed} failed`);
}
