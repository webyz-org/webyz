/**
 * Create the live demo site and write its traffic up to now, without waiting
 * for the `demo-traffic` job to fill the history in a few runs.
 *
 *   npx tsx scripts/demo-site.ts
 *
 * Safe to repeat: it continues from the newest generated event. The job
 * (DEMO_SITE=on) keeps the site current afterwards.
 */
import "dotenv/config";

import { ensureDemoSite, writeDemoTraffic } from "../src/core/demo/demo-site.service.js";
import { clickhouse } from "../src/lib/clickhouse.js";
import prisma from "../src/lib/prisma.js";
import { redis } from "../src/lib/redis.js";

const main = async () => {
  const site = await ensureDemoSite({ prisma, redis });
  if (!site) throw new Error("the demo site could not be created (see the line above)");
  console.log(`demo site ${site.id}`);

  const total = { sessions: 0, events: 0, engagements: 0 };
  for (;;) {
    const written = await writeDemoTraffic(clickhouse, site.id, new Date());
    total.sessions += written.sessions;
    total.events += written.events;
    total.engagements += written.engagements;
    console.log(`  +${written.sessions} sessions, +${written.events} events`);
    if (written.caughtUp) break;
  }
  console.log(`wrote ${total.sessions} sessions, ${total.events} events, ${total.engagements} engagements`);
};

main()
  .catch((err) => {
    console.error("failed:", err?.message ?? err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await clickhouse.close();
    await redis.quit().catch(() => undefined);
  });
