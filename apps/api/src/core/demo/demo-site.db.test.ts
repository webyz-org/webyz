/**
 * Provisioning the demo site against real Postgres: the owner, its comped
 * plan, the public site, goals and funnels. Run with RUN_DB_TESTS=1. Uses its
 * own domain, owner and slug, so a demo site already in the database is not
 * touched.
 */
import "dotenv/config";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../generated/prisma/client.js";
import { FUNNELS, GOALS, isDemoSite } from "./demo.config.js";
import { ensureDemoSite } from "./demo-site.service.js";

const RUN = process.env.RUN_DB_TESTS === "1" && Boolean(process.env.DATABASE_URL);
const skip = RUN ? false : "set RUN_DB_TESTS=1 with DATABASE_URL to run";

const marker = `demo-${randomUUID()}`;
const opts = { domain: `${marker}.example`, ownerEmail: `${marker}@example.test`, slug: marker };
const noRedis = { get: async () => null, setex: async () => "OK", del: async () => 1 } as unknown as Redis;
let prisma: PrismaClient;
const strangerEmail = `${marker}-stranger@example.test`;

before(() => {
  if (!RUN) return;
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
});

after(async () => {
  if (!RUN) return;
  await prisma.user.deleteMany({ where: { email: { in: [opts.ownerEmail, strangerEmail] } } });
  await prisma.$disconnect();
});

test("creates the owner on a comped Business plan, the public site, its goals and funnels", { skip }, async () => {
  const site = await ensureDemoSite({ prisma, redis: noRedis }, opts);
  assert.ok(site);

  const owner = await prisma.user.findUniqueOrThrow({
    where: { email: opts.ownerEmail },
    include: { subscriptions: { include: { plan: true } }, websites: { include: { goals: true, funnels: { include: { steps: true } } } } },
  });
  assert.equal(owner.password, null, "nobody can sign in as the owner");
  assert.ok(owner.emailVerifiedAt && owner.trialUsedAt);

  assert.equal(owner.subscriptions.length, 1);
  const [sub] = owner.subscriptions;
  assert.equal(sub.plan.code, "business");
  assert.equal(sub.status, "ACTIVE");
  assert.ok(sub.compedAt, "comped: never blocked at the allowance, never billed");
  assert.equal(sub.providerSubscriptionId, null);
  assert.equal(sub.restriction, "NONE");

  assert.equal(owner.websites.length, 1);
  const [website] = owner.websites;
  assert.equal(website.id, site.id);
  assert.equal(website.isPublic, true);
  assert.equal(website.publicSlug, opts.slug);
  assert.equal(website.sharePasswordHash, null);
  assert.equal(website.goals.length, GOALS.length);
  assert.equal(website.funnels.length, FUNNELS.length);
  assert.deepEqual(
    website.funnels.find((f) => f.name === FUNNELS[0].name)!.steps.sort((a, b) => a.position - b.position).map((s) => s.label),
    FUNNELS[0].steps.map((s) => s.label),
  );
});

test("running it again changes nothing", { skip }, async () => {
  const first = await ensureDemoSite({ prisma, redis: noRedis }, opts);
  const second = await ensureDemoSite({ prisma, redis: noRedis }, opts);
  assert.deepEqual(second, first);
  const owner = await prisma.user.findUniqueOrThrow({
    where: { email: opts.ownerEmail },
    include: { subscriptions: true, websites: { include: { goals: true, funnels: true } } },
  });
  assert.equal(owner.subscriptions.length, 1);
  assert.equal(owner.websites.length, 1);
  assert.equal(owner.websites[0].goals.length, GOALS.length);
  assert.equal(owner.websites[0].funnels.length, FUNNELS.length);
});

test("a fallback row slipped in by the backfill is ended and the comped plan restored", { skip }, async () => {
  const owner = await prisma.user.findUniqueOrThrow({ where: { email: opts.ownerEmail } });
  const free = await prisma.plan.findFirstOrThrow({ where: { isFree: true } });
  await prisma.subscription.updateMany({ where: { userId: owner.id }, data: { status: "CANCELED" } });
  await prisma.subscription.create({ data: { userId: owner.id, planId: free.id, status: "ACTIVE", currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 86_400_000) } });

  await ensureDemoSite({ prisma, redis: noRedis }, opts);

  const live = await prisma.subscription.findMany({ where: { userId: owner.id, status: "ACTIVE" }, include: { plan: true } });
  assert.equal(live.length, 1);
  assert.equal(live[0].plan.code, "business");
  assert.ok(live[0].compedAt);
});

test("a domain that belongs to a real account is left alone", { skip }, async () => {
  const stranger = await prisma.user.create({ data: { name: marker, email: strangerEmail, provider: "email" } });
  const domain = `${marker}-taken.example`;
  const theirs = await prisma.website.create({ data: { name: "Theirs", domain, userId: stranger.id } });

  const result = await ensureDemoSite({ prisma, redis: noRedis }, { ...opts, domain, slug: `${marker}-2` });

  assert.equal(result, null);
  const untouched = await prisma.website.findUniqueOrThrow({ where: { id: theirs.id } });
  assert.equal(untouched.isPublic, false);
  assert.equal(untouched.publicSlug, null);
  assert.equal(untouched.userId, stranger.id);
});

test("only the demo slug on a public site marks the demo site", () => {
  assert.equal(isDemoSite({ isPublic: true, publicSlug: "demo" }), true);
  assert.equal(isDemoSite({ isPublic: false, publicSlug: "demo" }), false);
  assert.equal(isDemoSite({ isPublic: true, publicSlug: "Zm9vYmFyYmF6cXV4MTIzNA" }), false);
  assert.equal(isDemoSite({ isPublic: true, publicSlug: null }), false);
});
