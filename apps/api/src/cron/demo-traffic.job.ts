import { ensureDemoSite, writeDemoTraffic } from "../core/demo/demo-site.service.js";
import { clickhouse } from "../lib/clickhouse.js";
import prisma from "../lib/prisma.js";
import { redis } from "../lib/redis.js";

let siteId: string | null = null;
let running = false;

/**
 * Every minute: write the demo site's traffic up to now (DEMO_SITE=on). The
 * first runs also create the site and fill in its history, which can outlast
 * the job's lock, hence the in-process guard against overlapping itself.
 */
export async function demoTrafficJob(): Promise<void | "skipped"> {
  if (running) return;
  running = true;
  try {
    if (!siteId) {
      const site = await ensureDemoSite({ prisma, redis });
      if (!site) return "skipped";
      siteId = site.id;
    }
    const written = await writeDemoTraffic(clickhouse, siteId, new Date());
    if (!written.caughtUp || written.sessions > 500) {
      console.log(
        `[demo] wrote ${written.sessions} sessions, ${written.events} events, ${written.engagements} engagements` +
          (written.caughtUp ? "" : "; history still filling in"),
      );
    }
  } finally {
    running = false;
  }
}
