import type { ClickHouseClient } from "@clickhouse/client";

import type { AppContext } from "../../lib/context.js";
import { invalidateEntitlements, LIVE_STATUSES } from "../billing/entitlements/entitlement.service.js";
import { addMonths } from "../billing/subscription/periods.js";
import {
  DEMO_BACKFILL_DAYS,
  DEMO_CURRENCY,
  DEMO_DOMAIN,
  DEMO_MAX_DAYS_PER_RUN,
  DEMO_NAME,
  DEMO_OWNER_EMAIL,
  DEMO_OWNER_NAME,
  DEMO_PLAN_CODE,
  DEMO_SLUG,
  FUNNELS,
  GOALS,
} from "./demo.config.js";
import { rowsForWindow } from "./generator.js";

type Deps = Pick<AppContext, "prisma" | "redis">;

const DAY = 86_400;

/**
 * Make sure the demo site exists: its owner, the owner's plan, the public
 * site, its goals and funnels. Idempotent, and it only ever touches rows it
 * created.
 *
 * The owner is an account nobody can sign in to (no password, an address that
 * cannot exist) on a comped Business row: a comped plan is never blocked at
 * its allowance, never billed and never falls to the no-plan state, which
 * would lock the dashboard and, after 60 days, delete the site.
 *
 * Returns null, with the reason logged, when it cannot: no Business plan
 * seeded, or the domain already belongs to a real account.
 */
export const ensureDemoSite = async ({ prisma, redis }: Deps, opts: { domain?: string; ownerEmail?: string; slug?: string } = {}) => {
  const domain = opts.domain ?? DEMO_DOMAIN;
  const email = opts.ownerEmail ?? DEMO_OWNER_EMAIL;
  const slug = opts.slug ?? DEMO_SLUG;

  const plan = await prisma.plan.findFirst({ where: { code: DEMO_PLAN_CODE, isActive: true }, select: { id: true } });
  if (!plan) {
    console.error(`[demo] no active ${DEMO_PLAN_CODE} plan; seed the plans first`);
    return null;
  }

  const now = new Date();
  const owner = await prisma.user.upsert({
    where: { email },
    update: {},
    create: { name: DEMO_OWNER_NAME, email, provider: "email", emailVerifiedAt: now, trialUsedAt: now },
    select: { id: true },
  });

  // Under the account's row lock, like every other writer of subscription rows.
  const planChanged = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${owner.id} FOR UPDATE`;
    const live = await tx.subscription.findMany({
      where: { userId: owner.id, status: { in: [...LIVE_STATUSES] } },
      select: { id: true, planId: true, compedAt: true, providerSubscriptionId: true },
    });
    if (live.some((sub) => sub.planId === plan.id && sub.compedAt && !sub.providerSubscriptionId) && live.length === 1) return false;
    // Anything else (a fallback row the hourly backfill slipped in) is ended.
    await tx.subscription.updateMany({ where: { id: { in: live.map((sub) => sub.id) } }, data: { status: "CANCELED", canceledAt: now } });
    await tx.subscription.create({
      data: {
        userId: owner.id,
        planId: plan.id,
        status: "ACTIVE",
        billingCycle: "MONTHLY",
        currentPeriodStart: now,
        currentPeriodEnd: addMonths(now),
        compedAt: now,
        compNote: "live demo site",
      },
    });
    return true;
  });
  if (planChanged) await invalidateEntitlements({ redis }, owner.id);

  const existing = await prisma.website.findUnique({ where: { domain }, select: { id: true, userId: true, isPublic: true, publicSlug: true, revenuePublic: true, currency: true } });
  if (existing && existing.userId !== owner.id) {
    console.error(`[demo] ${domain} belongs to another account; the demo site was not created`);
    return null;
  }
  const site = existing
    ? existing.isPublic && existing.publicSlug === slug && existing.revenuePublic && existing.currency === DEMO_CURRENCY
      ? existing
      : await prisma.website.update({
          where: { id: existing.id },
          // The demo shows its made-up revenue, which a shared dashboard hides by default.
          data: { isPublic: true, publicSlug: slug, sharePasswordHash: null, revenuePublic: true, currency: DEMO_CURRENCY },
        })
    : await prisma.website.create({
        data: { name: DEMO_NAME, domain, timezone: "UTC", userId: owner.id, isPublic: true, publicSlug: slug, revenuePublic: true, currency: DEMO_CURRENCY },
      });

  await prisma.goal.createMany({
    data: GOALS.map((goal) => ({ websiteId: site.id, name: goal.name, eventName: goal.eventName ?? null, pagePath: goal.pagePath ?? null })),
    skipDuplicates: true,
  });
  for (const funnel of FUNNELS) {
    const found = await prisma.funnel.findUnique({ where: { websiteId_name: { websiteId: site.id, name: funnel.name } }, select: { id: true } });
    if (found) continue;
    await prisma.funnel.create({
      data: {
        websiteId: site.id,
        name: funnel.name,
        steps: {
          create: funnel.steps.map((step, position) => ({
            position,
            label: step.label,
            eventName: step.eventName ?? null,
            pagePath: step.pagePath ?? null,
          })),
        },
      },
    });
  }

  return { id: site.id, ownerId: owner.id };
};

const insertRows = async (clickhouse: ClickHouseClient, table: string, rows: Record<string, unknown>[]) => {
  if (rows.length) await clickhouse.insert({ table, values: rows, format: "JSONEachRow" });
};

/** The newest generated event, which is how far the traffic has been written. */
const watermark = async (clickhouse: ClickHouseClient, websiteId: string) => {
  const result = await clickhouse.query({
    query: `SELECT toUnixTimestamp(max(timestamp)) AS at, count() AS n FROM events WHERE website_id = {websiteId:String}`,
    query_params: { websiteId },
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ at: number; n: string }>();
  return row && Number(row.n) > 0 ? Number(row.at) : null;
};

/**
 * Write the demo traffic from where it stops to `now`. The first run starts
 * DEMO_BACKFILL_DAYS back; a run covers at most DEMO_MAX_DAYS_PER_RUN, so the
 * history fills in over the first few runs and a long outage catches up the
 * same way. Within a day, events go in last: they are the watermark, so a run
 * that dies part way is repeated rather than skipped.
 */
export const writeDemoTraffic = async (clickhouse: ClickHouseClient, websiteId: string, now: Date) => {
  const until = Math.floor(now.getTime() / 1000);
  const earliest = until - DEMO_BACKFILL_DAYS * DAY;
  let after = Math.max((await watermark(clickhouse, websiteId)) ?? earliest, earliest);
  const stop = Math.min(until, after + DEMO_MAX_DAYS_PER_RUN * DAY);

  const written = { sessions: 0, events: 0, engagements: 0, caughtUp: stop === until };
  while (after < stop) {
    const to = Math.min(after + DAY, stop);
    const rows = rowsForWindow(websiteId, after, to);
    await insertRows(clickhouse, "sessions", rows.sessions);
    await insertRows(clickhouse, "engagements", rows.engagements);
    await insertRows(clickhouse, "events", rows.events);
    written.sessions += rows.sessions.length;
    written.events += rows.events.length;
    written.engagements += rows.engagements.length;
    after = to;
  }
  return written;
};
