import { ENCRYPTION_KEY, IS_PROD } from "../../../config/env.js";
import { deletePaymentsQuery, paymentAttributionQuery } from "../../../db/clickhouse/revenue.js";
import {
  revenueConnectionNotFound,
  revenueEncryptionMissing,
  revenueKeyInvalid,
  revenueKeyRefused,
  revenueProviderUnknown,
  revenueSyncTooSoon,
} from "../../../errors/domain-errors.js";
import type { AppContext } from "../../../lib/context.js";
import { encryptSecret } from "../../gsc/token-crypto.js";
import { getManagedWebsite } from "../../website/website.service.js";
import { forgetRevenueSeen } from "../scope.js";
import { sourceFor as realSourceFor } from "./sources.js";
import { runRevenueSync } from "./sync.service.js";
import { PROVIDERS, PROVIDER_LABELS, ProviderError, isProvider, type PaymentSource, type Provider } from "./types.js";

/**
 * A site's payment provider connections: the owner or an admin pastes a
 * read-only key, it is checked against the provider, stored encrypted and
 * never returned. Only its last four characters are kept in the clear, so
 * the settings page can say which key is in use.
 */
type SourceFor = (provider: Provider, key: string) => PaymentSource;

/** The stretch the settings page reports the attributed share over. */
export const ATTRIBUTION_DAYS = 30;

/** Seconds between two manual syncs of one connection. */
export const MANUAL_SYNC_SECONDS = 60;

/**
 * Pure: the reason a pasted key cannot be the right kind, or null. Shape
 * only; the provider decides whether it works.
 */
export const keyProblem = (provider: Provider, key: string): string | null => {
  if (key.length < 20 || key.length > 400 || /\s/.test(key)) return "That does not look like an API key.";
  if (provider === "stripe") {
    if (key.startsWith("pk_")) {
      return "That is a publishable key, which cannot read payments. Create a restricted key (it starts with rk_) with read access to Charges and Refunds, Payment Disputes, and Checkout Sessions.";
    }
    if (key.startsWith("whsec_")) return "That is a webhook signing secret, not an API key.";
    if (!/^(rk|sk)_(live|test)_/.test(key)) {
      return "A Stripe key starts with rk_live_ or rk_test_. Create a restricted key with read access to Charges and Refunds, Payment Disputes, and Checkout Sessions.";
    }
    return null;
  }
  if (key.startsWith("pdl_") && !/^pdl_(live|sdbx)_apikey_/.test(key)) {
    return "That is not a Paddle API key. Create one under Developer tools, Authentication, with read access to transactions and adjustments.";
  }
  if (/^(live|test)_[0-9a-f]{20,}$/.test(key)) return "That is a client-side token, which cannot read payments. Paste an API key.";
  return null;
};

/** Whether a key can be stored: production needs a real ENCRYPTION_KEY, development falls back to a fixed one. */
export const canStoreKeys = (): boolean => !IS_PROD || /^[0-9a-fA-F]{64}$/.test(ENCRYPTION_KEY);

const DAY_MS = 86_400_000;

type Row = {
  provider: string;
  keyHint: string;
  accountLabel: string;
  syncedThrough: Date | null;
  lastSyncAt: Date | null;
  lastError: string | null;
  createdAt: Date;
};

const present = (row: Row, now: Date) => ({
  provider: row.provider,
  name: isProvider(row.provider) ? PROVIDER_LABELS[row.provider] : row.provider,
  account: row.accountLabel,
  keyHint: row.keyHint,
  connectedAt: row.createdAt,
  lastSyncAt: row.lastSyncAt,
  syncedThrough: row.syncedThrough,
  /** `importing` while the first year of history is still arriving. */
  status: row.lastError
    ? ("error" as const)
    : !row.syncedThrough || now.getTime() - row.syncedThrough.getTime() > DAY_MS
      ? ("importing" as const)
      : ("ok" as const),
  error: row.lastError,
});

const selected = {
  provider: true,
  keyHint: true,
  accountLabel: true,
  syncedThrough: true,
  lastSyncAt: true,
  lastError: true,
  createdAt: true,
} as const;

export const listRevenueConnections = async (ctx: AppContext, userId: string, siteId: string) => {
  await getManagedWebsite(ctx, userId, siteId);
  const rows = await ctx.prisma.revenueConnection.findMany({
    where: { websiteId: siteId },
    select: selected,
    orderBy: { createdAt: "asc" },
  });
  const now = new Date();
  // A count for the page, not a fact anything depends on: absent if ClickHouse is.
  const attribution = rows.length
    ? await paymentAttributionQuery(ctx.clickhouse, siteId, ATTRIBUTION_DAYS).catch(() => null)
    : null;
  return {
    providers: PROVIDERS.map((provider) => ({ provider, name: PROVIDER_LABELS[provider] })),
    canStoreKeys: canStoreKeys(),
    connections: rows.map((row) => ({
      ...present(row, now),
      /** Payments in the last `days` days, and how many were credited to a visit. */
      attribution: attribution
        ? { days: ATTRIBUTION_DAYS, ...(attribution.get(row.provider) ?? { payments: 0, attributed: 0 }) }
        : null,
    })),
  };
};

export const connectRevenueProvider = async (
  ctx: AppContext,
  userId: string,
  siteId: string,
  input: { provider: string; key: string },
  options: { sourceFor?: SourceFor; background?: boolean } = {},
) => {
  await getManagedWebsite(ctx, userId, siteId);
  if (!isProvider(input.provider)) throw revenueProviderUnknown();
  const provider = input.provider;
  const key = input.key.trim();
  const problem = keyProblem(provider, key);
  if (problem) throw revenueKeyInvalid(problem);
  if (!canStoreKeys()) throw revenueEncryptionMissing();

  const sourceFor = options.sourceFor ?? realSourceFor;
  let label: string;
  try {
    ({ label } = await sourceFor(provider, key).verify());
  } catch (err) {
    if (!(err instanceof ProviderError)) throw err;
    if (err.kind === "auth") {
      throw revenueKeyRefused(
        `${PROVIDER_LABELS[provider]} refused that key. Check that it is active and can read ${provider === "stripe" ? "Charges and Refunds, Payment Disputes, and Checkout Sessions" : "transactions and adjustments"}.`,
        false,
      );
    }
    throw revenueKeyRefused(`${PROVIDER_LABELS[provider]} could not be reached to check the key. Try again shortly.`, true);
  }

  const data = {
    secret: encryptSecret(key),
    keyHint: key.slice(-4),
    accountLabel: label,
    lastError: null,
    failures: 0,
    lastSyncAt: null,
  };
  const existing = await ctx.prisma.revenueConnection.findUnique({
    where: { websiteId_provider: { websiteId: siteId, provider } },
    select: { id: true },
  });
  // A replaced key keeps `syncedThrough`: the same account's payments are
  // already stored, and re-reading a year of them would change nothing.
  const row = existing
    ? await ctx.prisma.revenueConnection.update({ where: { id: existing.id }, data })
    : await ctx.prisma.revenueConnection.create({ data: { ...data, websiteId: siteId, provider } });

  // The first windows start now rather than at the job's next tick; the job
  // carries on from wherever this gets to.
  const first = runRevenueSync(ctx, { connectionId: row.id, sourceFor }).catch((err: unknown) => {
    console.error(`[revenue-sync] first sync of ${row.id} failed: ${err instanceof Error ? err.name : "unknown"}`);
  });
  if (options.background === false) await first;

  return present(row, new Date());
};

export const disconnectRevenueProvider = async (ctx: AppContext, userId: string, siteId: string, provider: string) => {
  await getManagedWebsite(ctx, userId, siteId);
  const removed = await ctx.prisma.revenueConnection.deleteMany({ where: { websiteId: siteId, provider } });
  if (removed.count === 0) throw revenueConnectionNotFound();
  // The payments go with the key: without it they could never be corrected
  // by a later refund, and a reconnect reads them again.
  await deletePaymentsQuery(ctx.clickhouse, siteId, provider);
  await forgetRevenueSeen(ctx, siteId);
  return { disconnected: true };
};

export const syncRevenueProviderNow = async (
  ctx: AppContext,
  userId: string,
  siteId: string,
  provider: string,
  options: { sourceFor?: SourceFor } = {},
) => {
  await getManagedWebsite(ctx, userId, siteId);
  const connection = await ctx.prisma.revenueConnection.findUnique({
    where: { websiteId_provider: { websiteId: siteId, provider } },
    select: { id: true },
  });
  if (!connection) throw revenueConnectionNotFound();

  const claimed = await ctx.redis
    .set(`revenue:sync-now:${connection.id}`, "1", "EX", MANUAL_SYNC_SECONDS, "NX")
    .catch(() => "OK");
  if (claimed !== "OK") throw revenueSyncTooSoon(MANUAL_SYNC_SECONDS);

  await runRevenueSync(ctx, { connectionId: connection.id, sourceFor: options.sourceFor });
  const row = await ctx.prisma.revenueConnection.findUnique({ where: { id: connection.id }, select: selected });
  if (!row) throw revenueConnectionNotFound();
  return present(row, new Date());
};
