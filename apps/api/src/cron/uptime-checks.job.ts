import { runUptimeChecks } from "../core/uptime/runner.service.js";
import { clickhouse } from "../lib/clickhouse.js";
import prisma from "../lib/prisma.js";
import { redis } from "../lib/redis.js";

/** Every minute: run the uptime monitors that are due. */
export async function uptimeChecksJob() {
  const result = await runUptimeChecks({ prisma, clickhouse, redis }, new Date());
  if (result.wentDown || result.recovered || result.errors || result.deferred || result.networkSuspect) {
    console.log(
      `[uptime] ${result.checked} checked, ${result.wentDown} went down, ${result.recovered} recovered, ` +
        `${result.emails} email(s), ${result.deferred} deferred, ${result.errors} error(s)` +
        (result.networkSuspect ? ", failures discarded (own network)" : ""),
    );
  }
}
