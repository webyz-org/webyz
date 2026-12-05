import type { AppContext } from "../../../lib/context.js";
import { FRONTEND_URL } from "../../../config/env.js";
import { badRequest, notFound } from "../../../errors/http-errors.js";
import { lifetimeGrantedEmail, lifetimeRefundedEmail } from "../../email/templates/index.js";
import { BILLING_CONFIG } from "../catalog/billing.config.js";
import { parseEntitlements } from "../catalog/entitlements.schema.js";
import { invalidateEntitlements } from "../entitlements/entitlement.service.js";
import { assignFreePlan } from "../free-plan.service.js";
import { freePlanRetired, isNoPlanRow } from "../no-plan/no-plan.js";
import { notifyOnce } from "../notifications/notification.service.js";
import type { BillingProvider, ProviderInvoice } from "../provider/billing-provider.js";
import { reconcileRestriction } from "../state/restriction.service.js";
import { addMonths } from "../subscription/periods.js";
import { reconcileSitesToLimit } from "../subscription/site-limit.service.js";
import { closeOpenPeriods } from "../usage/aggregation.service.js";
import { isFullyRefunded, lifetimeOffer, type LifetimeOffer } from "./lifetime.js";

/**
 * The lifetime (Founder) purchase: one payment, the lifetime plan for good.
 *
 * It is not a subscription at the provider. The customer pays a one-time price
 * in the same overlay checkout; the paid transaction is the only provider
 * object. Locally the entitlement is the PAID `lifetime_purchases` row, and the
 * plan is an ordinary local subscription row on the lifetime plan: a hard
 * limit with monthly usage periods rolled by `rollLocalUsagePeriods`, exactly
 * like a free row, because with no card on file overage cannot be billed.
 *
 * The purchase outlives the row. Whenever an account falls back to "no paid
 * subscription" (a subscription bought on top ends, the hourly backfill),
 * `assignFreePlan` gives a holder the lifetime plan instead of the fallback
 * plan, so nothing else has to know.
 *
 * What decides, in order of trust:
 *  - the transaction's line price id says it is a lifetime purchase and which
 *    tier (custom data is set by a browser and is only a hint);
 *  - the transaction's customer id says whose it is;
 *  - the provider's status says whether it is paid, and its approved
 *    adjustments say whether it was refunded.
 */

type Ctx = Pick<AppContext, "prisma" | "redis"> & Partial<Pick<AppContext, "clickhouse">>;

const LIVE = ["ACTIVE", "TRIALING", "PAST_DUE", "UNPAID"] as const;
/** Transaction-scoped advisory lock serialising seat reservations. */
const SEAT_LOCK = 7_265_001;
const PURCHASE_KIND = "lifetime";

type Db = Pick<AppContext["prisma"], "lifetimeTier" | "lifetimePurchase">;

/** Seats paid for, plus seats held by a checkout that is still open. */
const seatsTaken = (db: Db, now: Date) =>
  db.lifetimePurchase.count({
    where: { OR: [{ status: "PAID" }, { status: "PENDING", expiresAt: { gt: now } }] },
  });

const readTiers = (db: Db) => db.lifetimeTier.findMany({ orderBy: { tier: "asc" } });

const lifetimePlan = ({ prisma }: Pick<AppContext, "prisma">) =>
  prisma.plan.findFirst({ where: { code: BILLING_CONFIG.lifetime.planCode, isActive: true } });

export type LifetimeOfferView = LifetimeOffer & {
  planName: string;
  planDescription: string | null;
  entitlements: ReturnType<typeof parseEntitlements>;
  currency: string;
  refundDays: number;
  /** A checkout can be opened: a provider is configured and the current tier has a price. */
  purchasable: boolean;
};

/**
 * The offer as the pricing page and the billing page show it, or null when
 * this installation has no lifetime plan. Public: it carries no account data.
 */
export const getLifetimeOffer = async (
  ctx: Pick<AppContext, "prisma">,
  opts: { billingEnabled: boolean },
  now: Date = new Date(),
): Promise<LifetimeOfferView | null> => {
  const plan = await lifetimePlan(ctx);
  if (!plan) return null;
  const [tiers, taken] = await Promise.all([readTiers(ctx.prisma), seatsTaken(ctx.prisma, now)]);
  const offer = lifetimeOffer(tiers, taken);
  if (offer.totalSeats === 0) return null;
  const currentTier = offer.current ? tiers.find((t) => t.tier === offer.current!.tier) : null;
  return {
    ...offer,
    planName: plan.name,
    planDescription: plan.description,
    entitlements: parseEntitlements(plan.entitlements),
    currency: plan.currency,
    refundDays: BILLING_CONFIG.lifetime.refundDays,
    purchasable: opts.billingEnabled && Boolean(currentTier?.providerPriceId),
  };
};

/** Whether the account owns a lifetime purchase that has not been refunded. */
export const holdsLifetime = async ({ prisma }: Pick<AppContext, "prisma">, userId: string) =>
  (await prisma.lifetimePurchase.count({ where: { userId, status: "PAID" } })) > 0;

/**
 * Open a checkout for the next seat. Holds the seat (and so the price) for
 * `reservationMinutes`; asking again within that time reuses the same hold, so
 * reopening the overlay cannot eat the tier.
 */
export const startLifetimeCheckout = async (
  ctx: Pick<AppContext, "prisma">,
  provider: BillingProvider,
  userId: string,
  now: Date = new Date(),
) => {
  const { prisma } = ctx;
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw notFound("User not found");
  const plan = await lifetimePlan(ctx);
  if (!plan) throw badRequest("The lifetime plan is not available on this server.");

  if (await holdsLifetime(ctx, userId)) throw badRequest(`You already own the ${plan.name} plan.`);

  // One thing billed at a time. Buying over a running subscription would leave
  // a card being charged for a plan the lifetime plan replaces, and ending it
  // early is a refund decision, not something to do silently.
  const subscribed = await prisma.subscription.findFirst({
    where: { userId, status: { in: [...LIVE] }, providerSubscriptionId: { not: null } },
    select: { id: true },
  });
  if (subscribed) {
    throw badRequest(
      `You have a paid subscription. Cancel it first; you can buy the ${plan.name} plan once it has ended, or write to us and we will switch you over.`,
    );
  }

  const reservation = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SEAT_LOCK})`;
    const tiers = await readTiers(tx);

    const held = await tx.lifetimePurchase.findFirst({
      where: { userId, status: "PENDING", expiresAt: { gt: now } },
      orderBy: { createdAt: "desc" },
    });
    const holdUntil = new Date(now.getTime() + BILLING_CONFIG.lifetime.reservationMinutes * 60_000);
    if (held) {
      const tier = tiers.find((t) => t.tier === held.tier);
      if (tier?.providerPriceId && tier.priceCents === held.priceCents) {
        // Reopening the form starts the clock again: a hold with a minute left
        // would lapse while the card is being typed.
        await tx.lifetimePurchase.update({ where: { id: held.id }, data: { expiresAt: holdUntil } });
        return { id: held.id, priceId: tier.providerPriceId, tier: held.tier, priceCents: held.priceCents };
      }
      // The tier it held is no longer sellable as held: give the seat back
      // before taking another, so one account never holds two.
      await tx.lifetimePurchase.updateMany({
        where: { userId, status: "PENDING", expiresAt: { gt: now } },
        data: { expiresAt: now },
      });
    }
    // Holds that lapsed long ago are only clutter.
    await tx.lifetimePurchase.deleteMany({
      where: { status: "PENDING", providerTransactionId: null, expiresAt: { lt: new Date(now.getTime() - 7 * 86_400_000) } },
    });

    const offer = lifetimeOffer(tiers, await seatsTaken(tx, now));
    if (!offer.current) throw badRequest(`Every ${plan.name} seat has been sold.`);
    const tier = tiers.find((t) => t.tier === offer.current!.tier)!;
    if (!tier.providerPriceId) throw badRequest(`The ${plan.name} plan is not on sale yet.`);

    const created = await tx.lifetimePurchase.create({
      data: {
        userId,
        tier: tier.tier,
        priceCents: tier.priceCents,
        status: "PENDING",
        expiresAt: holdUntil,
      },
    });
    return { id: created.id, priceId: tier.providerPriceId, tier: tier.tier, priceCents: tier.priceCents };
  });

  let customerId = user.providerCustomerId;
  if (!customerId) {
    const created = await provider.createCustomer({ email: user.email, name: user.name ?? undefined, userId: user.id });
    customerId = created.customerId;
    await prisma.user.update({ where: { id: userId }, data: { providerCustomerId: customerId } });
  }

  const handle = await provider.startCheckout({
    customerId,
    basePriceId: reservation.priceId,
    metadata: { userId: user.id, purchase: PURCHASE_KIND, purchaseId: reservation.id },
    successUrl: `${FRONTEND_URL}/settings/billing?payment=success`,
  });
  return { ...handle, lifetime: { tier: reservation.tier, priceCents: reservation.priceCents } };
};

/** The tier a transaction bought, by its line price ids. Null: not a lifetime purchase. */
const tierOf = async ({ prisma }: Pick<AppContext, "prisma">, invoice: ProviderInvoice) => {
  const priceIds = invoice.lines.map((l) => l.priceId).filter((id): id is string => Boolean(id));
  if (!priceIds.length) return null;
  return prisma.lifetimeTier.findFirst({ where: { providerPriceId: { in: priceIds } } });
};

const PAID_STATUSES = new Set(["paid", "completed"]);

export type GrantOutcome =
  | "not_lifetime"
  | "not_paid"
  | "granted"
  | "already_granted"
  /** The purchase was refunded (before or after it was recorded): nothing to grant. */
  | "refunded"
  /** Paid, but for a seat that was not on offer to this account at that price. Refund it. */
  | "rejected_refund_due"
  /** Paid and recorded, but a provider subscription is live: the plan follows when it ends. */
  | "recorded_behind_subscription";

type Tx = Parameters<Parameters<AppContext["prisma"]["$transaction"]>[0]>[0];

/**
 * Put the account on the lifetime plan, inside the caller's transaction and
 * under the user row lock. Retires the local row it replaces (trial, free,
 * no-plan); a live provider subscription is left alone, and the plan follows
 * when it ends (`assignFreePlan`).
 */
const ensureLifetimeRow = async (tx: Tx, userId: string, planId: string, now: Date) => {
  const liveRows = await tx.subscription.findMany({
    where: { userId, status: { in: [...LIVE] } },
    select: { id: true, planId: true, providerSubscriptionId: true },
  });
  const onPlan = liveRows.find((r) => r.planId === planId && r.providerSubscriptionId === null);
  if (onPlan) return { subscriptionId: onPlan.id, retiredIds: [] as string[], created: false, behind: false };
  if (liveRows.some((r) => r.providerSubscriptionId !== null)) {
    return { subscriptionId: null, retiredIds: [] as string[], created: false, behind: true };
  }
  const retiredIds = liveRows.map((r) => r.id);
  await tx.subscription.updateMany({ where: { id: { in: retiredIds } }, data: { status: "CANCELED", canceledAt: now } });
  const row = await tx.subscription.create({
    data: {
      userId,
      planId,
      status: "ACTIVE",
      billingCycle: "MONTHLY",
      currentPeriodStart: now,
      currentPeriodEnd: addMonths(now),
    },
  });
  return { subscriptionId: row.id, retiredIds, created: true, behind: false };
};

/** After the lifetime row appeared or went: settle periods, restriction, cache and sites. */
const settleAccount = async (ctx: Ctx, userId: string, retiredIds: string[]) => {
  for (const id of retiredIds) await closeOpenPeriods(ctx, id);
  await reconcileRestriction(ctx, userId);
  await invalidateEntitlements(ctx, userId);
  // With no plan every site is paused by the restriction and none is made
  // inactive; in every other case the plan's site limit applies.
  const fallback = await ctx.prisma.subscription.findFirst({
    where: { userId, status: { in: [...LIVE] } },
    orderBy: { createdAt: "desc" },
    select: { status: true, createdAt: true, plan: { select: { isFree: true } } },
  });
  if (!(fallback && isNoPlanRow(fallback))) await reconcileSitesToLimit(ctx, userId, "PLAN_CHANGE");
};

/**
 * A transaction was paid. If it bought a lifetime seat, record the purchase
 * and put the account on the lifetime plan. Safe to call for every paid
 * transaction and any number of times for the same one.
 *
 * A price id is not a ticket. Anyone who has seen a tier's price id can open a
 * checkout on it later, when that tier is gone or the offer is sold out, so a
 * payment is honoured only when the seat was this account's to buy: it holds
 * (or held, within the grace) a reservation at that tier, or a seat is still
 * on offer at that price or less. Anything else is recorded in the log as a
 * refund to make, and no plan is given.
 */
export const grantLifetimeForTransaction = async (
  ctx: Ctx,
  invoice: ProviderInvoice,
  now: Date = new Date(),
  provider?: BillingProvider,
): Promise<GrantOutcome> => {
  const { prisma } = ctx;
  if (invoice.providerSubscriptionId) return "not_lifetime";
  const tier = await tierOf(ctx, invoice);
  const paid = PAID_STATUSES.has(invoice.status);
  if (!tier) {
    // The checkout said it was a lifetime purchase but no tier carries the
    // price it paid (a price archived or replaced while a form was open).
    // Money was taken and nothing here can grant it: fail loudly.
    if (paid && invoice.metadata?.purchase === PURCHASE_KIND) {
      throw new Error(`lifetime transaction ${invoice.id} is paid on a price no tier carries; grant by hand or refund`);
    }
    return "not_lifetime";
  }
  if (!paid) return "not_paid";

  const plan = await lifetimePlan(ctx);
  if (!plan) throw new Error(`lifetime transaction ${invoice.id} paid but plan "${BILLING_CONFIG.lifetime.planCode}" is not seeded`);

  // Whose it is: the provider's customer first, the checkout's hint second.
  const hintedUserId = invoice.metadata?.userId;
  const user =
    (invoice.customerId
      ? await prisma.user.findFirst({ where: { providerCustomerId: invoice.customerId }, select: { id: true, email: true, name: true } })
      : null) ??
    (hintedUserId ? await prisma.user.findUnique({ where: { id: hintedUserId }, select: { id: true, email: true, name: true } }) : null);
  if (!user) {
    // Money taken and nobody to give the plan to. Throwing keeps the webhook
    // FAILED so the provider redelivers and monitoring sees it.
    throw new Error(`lifetime transaction ${invoice.id} is paid but matches no account (customer ${invoice.customerId}); grant by hand or refund`);
  }

  // A payment first seen after it was refunded (the webhook failed, someone
  // refunded by hand, the redelivery then got through) must not grant.
  const known = await prisma.lifetimePurchase.findUnique({ where: { providerTransactionId: invoice.id }, select: { id: true } });
  if (!known && provider && isFullyRefunded(invoice.totalCents, await provider.getRefundState(invoice.id))) {
    console.log(`[lifetime] ${invoice.id}: already refunded when first seen, nothing granted`);
    return "refunded";
  }
  if ((invoice.discountCents ?? 0) > 0) {
    console.error(`[lifetime] ANOMALY ${invoice.id}: paid with a discount of ${invoice.discountCents}c on tier ${tier.tier}; check the discount code was meant for this price`);
  }

  const paidAt = invoice.paidAt ?? now;
  const graceMs = BILLING_CONFIG.lifetime.paymentGraceMinutes * 60_000;

  const result = await prisma.$transaction(async (tx) => {
    // The account's row lock, shared with assignFreePlan, syncSubscription and
    // the restriction writer.
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${user.id} FOR UPDATE`;

    const recorded = await tx.lifetimePurchase.findUnique({ where: { providerTransactionId: invoice.id } });
    if (recorded?.status === "REFUNDED") return { outcome: "refunded" as const };

    let purchaseId = recorded?.id ?? null;
    let fresh = false;
    if (!recorded) {
      if ((await tx.lifetimePurchase.count({ where: { userId: user.id, status: "PAID" } })) > 0) {
        return { outcome: "rejected_refund_due" as const, why: "the account already owns a lifetime purchase" };
      }
      // Seats are counted and taken under the same lock the checkout uses.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SEAT_LOCK})`;
      const holds = await tx.lifetimePurchase.findMany({
        where: { userId: user.id, status: "PENDING", tier: tier.tier, expiresAt: { gt: new Date(paidAt.getTime() - graceMs) } },
        orderBy: { createdAt: "desc" },
      });
      const hold = holds.find((h) => h.id === invoice.metadata?.purchaseId) ?? holds[0] ?? null;
      if (!hold) {
        const offer = lifetimeOffer(await readTiers(tx), await seatsTaken(tx, now));
        if (!offer.current || offer.current.priceCents > tier.priceCents) {
          return {
            outcome: "rejected_refund_due" as const,
            why: offer.current
              ? `tier ${tier.tier} (${tier.priceCents}c) is sold; the offer is at ${offer.current.priceCents}c`
              : "every seat is sold",
          };
        }
      }
      const paidData = {
        status: "PAID" as const,
        providerTransactionId: invoice.id,
        paidAt,
        // The transaction is the truth about what was bought, whatever the hold said.
        tier: tier.tier,
        priceCents: tier.priceCents,
      };
      const purchase = hold
        ? await tx.lifetimePurchase.update({ where: { id: hold.id }, data: paidData })
        : await tx.lifetimePurchase.create({ data: { userId: user.id, expiresAt: now, ...paidData } });
      purchaseId = purchase.id;
      fresh = true;
    }

    const row = await ensureLifetimeRow(tx, user.id, plan.id, now);
    if (row.behind) return { outcome: "recorded_behind_subscription" as const, purchaseId };
    return {
      outcome: fresh || row.created ? ("granted" as const) : ("already_granted" as const),
      purchaseId,
      subscriptionId: row.subscriptionId,
      retiredIds: row.retiredIds,
    };
  });

  if (result.outcome === "refunded") return result.outcome;
  if (result.outcome === "rejected_refund_due") {
    console.error(
      `[lifetime] ANOMALY ${invoice.id}: user ${user.id} paid ${invoice.totalCents}c for a lifetime seat that was not on offer (${result.why}). No plan given: refund this transaction.`,
    );
    return result.outcome;
  }
  if (result.outcome === "recorded_behind_subscription") {
    console.error(
      `[lifetime] ANOMALY ${invoice.id}: user ${user.id} bought a lifetime seat while a provider subscription is live; the lifetime plan applies when that subscription ends. Cancel it at the provider if the customer wants it now.`,
    );
    return result.outcome;
  }

  await settleAccount(ctx, user.id, result.retiredIds);

  if (result.subscriptionId && result.purchaseId) {
    const ents = parseEntitlements(plan.entitlements);
    await notifyOnce(ctx, {
      subscriptionId: result.subscriptionId,
      kind: "lifetime_granted",
      scopeKey: result.purchaseId,
      message: lifetimeGrantedEmail(user.email, {
        name: user.name,
        planName: plan.name,
        includedEvents: ents.events_per_period,
        sites: ents.sites,
        refundDays: BILLING_CONFIG.lifetime.refundDays,
      }),
    });
  }
  if (result.outcome === "granted") console.log(`[lifetime] user ${user.id} granted ${plan.name} (tier ${tier.tier}, transaction ${invoice.id})`);
  return result.outcome;
};

export type RevokeOutcome = "not_lifetime" | "not_refunded" | "revoked" | "already_revoked" | "restored";

/**
 * Money moved on a transaction (a refund, a chargeback, a chargeback
 * reversed). If it was a lifetime purchase, bring the purchase and the plan
 * into line with what the provider now shows, never with the event:
 *
 *  - fully refunded or charged back: the purchase ends, the seat returns to
 *    the offer and the account falls to whatever an account with no paid plan
 *    gets;
 *  - a chargeback that was reversed (the money is back with us): the purchase
 *    and the plan come back;
 *  - a partial refund changes nothing.
 *
 * Every step is repeatable: a crash between ending the purchase and settling
 * the account is finished by the redelivery.
 */
export const revokeLifetimeIfRefunded = async (
  ctx: Ctx,
  provider: BillingProvider,
  transactionId: string,
  now: Date = new Date(),
): Promise<RevokeOutcome> => {
  const { prisma } = ctx;
  const purchase = await prisma.lifetimePurchase.findUnique({ where: { providerTransactionId: transactionId } });
  if (!purchase) return "not_lifetime";

  const [invoice, state] = await Promise.all([provider.getTransaction(transactionId), provider.getRefundState(transactionId)]);
  const gone = isFullyRefunded(invoice.totalCents, state);
  const plan = await prisma.plan.findFirst({ where: { code: BILLING_CONFIG.lifetime.planCode } });
  const userId = purchase.userId;

  if (!gone) {
    if (purchase.status !== "REFUNDED") {
      if (state.refundedCents > 0) console.log(`[lifetime] ${transactionId}: partial refund of ${state.refundedCents}c of ${invoice.totalCents}c, plan kept`);
      return "not_refunded";
    }
    // Ended, and the provider no longer shows the money gone. Only a reversed
    // chargeback does that; a refund is never undone.
    if (state.refundedCents > 0 || !plan) return "already_revoked";
    const restored = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
      const claimed = await tx.lifetimePurchase.updateMany({
        where: { id: purchase.id, status: "REFUNDED" },
        data: { status: "PAID", refundedAt: null },
      });
      if (claimed.count === 0) return null;
      return ensureLifetimeRow(tx, userId, plan.id, now);
    });
    if (!restored) return "not_refunded";
    if (!restored.behind) await settleAccount(ctx, userId, restored.retiredIds);
    console.log(`[lifetime] purchase ${purchase.id} (transaction ${transactionId}) restored: chargeback reversed`);
    return "restored";
  }

  const ended = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
    const claimed = await tx.lifetimePurchase.updateMany({
      where: { id: purchase.id, status: "PAID" },
      data: { status: "REFUNDED", refundedAt: now },
    });
    // Another paid purchase (a double payment, one of them refunded) keeps the plan.
    if ((await tx.lifetimePurchase.count({ where: { userId, status: "PAID" } })) > 0) return { claimed: claimed.count > 0, rowIds: [] as string[] };
    // End the plan in the same transaction as the purchase. Also on a repeat
    // call, so a lifetime row can never outlive its purchase.
    const rows = plan
      ? await tx.subscription.findMany({
          where: { userId, planId: plan.id, providerSubscriptionId: null, status: { in: [...LIVE] } },
          select: { id: true },
        })
      : [];
    const rowIds = rows.map((r) => r.id);
    if (rowIds.length) {
      await tx.subscription.updateMany({
        where: { id: { in: rowIds } },
        data: { status: "CANCELED", canceledAt: now, restriction: "NONE", restrictedAt: null },
      });
    }
    return { claimed: claimed.count > 0, rowIds };
  });

  // Idempotent, so it also completes a run that died after the transaction.
  await assignFreePlan(ctx, userId);
  await settleAccount(ctx, userId, ended.rowIds);

  // The notice hangs off the lifetime row that ended, found again on a repeat call.
  const endedRow =
    ended.rowIds[0] ??
    (plan
      ? (
          await prisma.subscription.findFirst({
            where: { userId, planId: plan.id, providerSubscriptionId: null, status: "CANCELED" },
            orderBy: { canceledAt: "desc" },
            select: { id: true },
          })
        )?.id
      : undefined);
  const stillOwns = (await prisma.lifetimePurchase.count({ where: { userId, status: "PAID" } })) > 0;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, name: true } });
  if (endedRow && user && !stillOwns) {
    await notifyOnce(ctx, {
      subscriptionId: endedRow,
      kind: "lifetime_refunded",
      scopeKey: purchase.id,
      message: lifetimeRefundedEmail(user.email, {
        name: user.name,
        planName: plan?.name ?? "lifetime",
        chargedBack: state.chargedBack,
        noPlan: freePlanRetired(),
      }),
    });
  }
  if (!ended.claimed) return "already_revoked";
  console.log(`[lifetime] purchase ${purchase.id} (transaction ${transactionId}) ${state.chargedBack ? "charged back" : "refunded"}; seat returned`);
  return "revoked";
};
