/**
 * Sandbox scenario: the lifetime (Founder) purchase, its refund, and both
 * sides of the result.
 *
 *   PW_FILE=/path/outside/the/repo npx tsx scripts/paddle/sandbox/lifetime-purchase.ts --create
 *   npx tsx scripts/paddle/sandbox/lifetime-purchase.ts --status --email <e>
 *   npx tsx scripts/paddle/sandbox/lifetime-purchase.ts --refund --email <e> [--partial <cents>]
 *
 * `--create` makes a verified local account on a trial (no email is sent) and
 * writes its generated password to PW_FILE, never to the terminal. The
 * purchase itself is a human step: sign in to the local dashboard, buy the
 * plan from the billing page and pay with Paddle's test card. A one-time
 * price cannot be paid through the API, which is why this is not automated.
 *
 * `--refund` raises a refund adjustment on the account's paid transaction.
 * Paddle approves sandbox refunds on its own after a few minutes; the plan is
 * only revoked once the refund is approved, so `--status` shows "pending"
 * first.
 *
 * Sandbox only: it refuses any key that is not a sandbox key.
 */
import "dotenv/config";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { PrismaPg } from "@prisma/adapter-pg";
import { Environment, LogLevel, Paddle } from "@paddle/paddle-node-sdk";

import { PrismaClient } from "../../../src/generated/prisma/client.js";
import { hashPassword } from "../../../src/core/auth/password.service.js";

const apiKey = (process.env.PADDLE_API_KEY ?? "").trim();
if (!apiKey.includes("sdbx")) {
  console.error("Sandbox only: PADDLE_API_KEY must be a sandbox key.");
  process.exit(2);
}
const has = (name: string) => process.argv.includes(name);
const arg = (name: string) => (has(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
const paddle = new Paddle(apiKey, { environment: Environment.sandbox, logLevel: LogLevel.error });
const iso = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 19) + "Z" : "-");

const create = async () => {
  const pwFile = process.env.PW_FILE;
  if (!pwFile) {
    console.error("Set PW_FILE to a path outside the repository; the password is written there.");
    process.exit(2);
  }
  // Imported here, not at the top: these open the process-wide Redis client.
  const { redis } = await import("../../../src/lib/redis.js");
  const { startSubscriptionForNewUser } = await import("../../../src/core/billing/trial/trial.service.js");

  const password = randomBytes(15).toString("base64url");
  const email = `sandbox+${Date.now()}@webyz.test`;
  const user = await prisma.user.create({
    data: { email, name: "Sandbox Founder", password: await hashPassword(password), provider: "email", emailVerifiedAt: new Date() },
    select: { id: true },
  });
  await startSubscriptionForNewUser({ prisma, redis }, user.id);
  writeFileSync(pwFile, password, { mode: 0o600 });
  console.log(`account ${email} (${user.id}), password written to PW_FILE`);
};

const findUser = async () => {
  const email = arg("--email");
  if (!email) {
    console.error("Pass --email <account email>");
    process.exit(2);
  }
  return prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true, email: true, providerCustomerId: true } });
};

const status = async () => {
  const user = await findUser();
  console.log(`user ${user.email}  customer ${user.providerCustomerId ?? "-"}`);

  const subs = await prisma.subscription.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: "asc" },
    select: { status: true, restriction: true, providerSubscriptionId: true, createdAt: true, plan: { select: { code: true } } },
  });
  console.log("subscriptions:");
  for (const s of subs) console.log(`  ${s.plan.code.padEnd(9)} ${s.status.padEnd(9)} restriction=${s.restriction} provider=${s.providerSubscriptionId ?? "-"} created=${iso(s.createdAt)}`);

  const purchases = await prisma.lifetimePurchase.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" } });
  console.log("lifetime purchases:");
  for (const p of purchases) {
    console.log(`  tier ${p.tier} ${p.priceCents}c ${p.status.padEnd(8)} txn=${p.providerTransactionId ?? "-"} paid=${iso(p.paidAt)} refunded=${iso(p.refundedAt)} holdUntil=${iso(p.expiresAt)}`);
  }

  const subIds = (await prisma.subscription.findMany({ where: { userId: user.id }, select: { id: true } })).map((s) => s.id);
  const notes = await prisma.billingNotification.findMany({ where: { subscriptionId: { in: subIds }, kind: { startsWith: "lifetime" } }, orderBy: { sentAt: "asc" } });
  console.log("lifetime notifications:");
  for (const n of notes) console.log(`  ${n.kind} delivered=${n.delivered} at=${iso(n.sentAt)}`);

  if (!user.providerCustomerId) return;
  console.log("provider transactions:");
  const txns = await paddle.transactions.list({ customerId: [user.providerCustomerId], perPage: 10 }).next();
  for (const t of txns) {
    console.log(`  ${t.id} ${String(t.status).padEnd(10)} total=${t.details?.totals?.grandTotal} ${t.currencyCode} sub=${t.subscriptionId ?? "-"} price=${t.items.map((i) => i.price?.id).join(",")}`);
    const adjustments = await paddle.adjustments.list({ transactionId: [t.id] }).next();
    for (const a of adjustments) console.log(`    adjustment ${a.id} ${a.action} ${a.status} total=${a.totals?.total}`);
  }

  const txnIds = txns.map((t) => t.id);
  const events = await prisma.billingEvent.findMany({ orderBy: { receivedAt: "desc" }, take: 80, select: { id: true, type: true, status: true, error: true, receivedAt: true, payload: true } });
  console.log("webhook events for these transactions:");
  for (const e of events.reverse()) {
    const text = JSON.stringify(e.payload ?? {});
    if (!txnIds.some((id) => text.includes(id))) continue;
    console.log(`  ${iso(e.receivedAt)} ${e.type.padEnd(22)} ${e.status}${e.error ? ` error=${e.error.slice(0, 120)}` : ""}`);
  }
};

const refund = async () => {
  const user = await findUser();
  const purchase = await prisma.lifetimePurchase.findFirstOrThrow({ where: { userId: user.id, status: "PAID" } });
  const txn = await paddle.transactions.get(purchase.providerTransactionId!);
  const partial = arg("--partial");
  const adjustment = await paddle.adjustments.create(
    partial
      ? {
          action: "refund",
          type: "partial",
          transactionId: txn.id,
          reason: "sandbox scenario: partial refund",
          items: [{ itemId: txn.details!.lineItems[0].id, type: "partial", amount: partial }],
        }
      : { action: "refund", type: "full", transactionId: txn.id, reason: "sandbox scenario: full refund" },
  );
  console.log(`adjustment ${adjustment.id} ${adjustment.action} ${adjustment.status} total=${adjustment.totals?.total} on ${txn.id}`);
};

const main = async () => {
  if (has("--create")) await create();
  else if (has("--refund")) await refund();
  else if (has("--status")) await status();
  else console.error("Pass --create, --status or --refund.");
};

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
