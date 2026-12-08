import crypto from "node:crypto";

import type { AppContext } from "../../../lib/context.js";
import { decryptSecret } from "../../gsc/token-crypto.js";
import { convert, getRates, type RateTable } from "../rates.js";
import { normalizeCurrency, round4 } from "../parse.js";
import { forgetRevenueSeen } from "../scope.js";
import { sourceFor as realSourceFor } from "./sources.js";
import { ProviderError, isProvider, type PaymentSource, type Provider, type ProviderPayment } from "./types.js";

/**
 * Pulls payments from every connected provider into ClickHouse `payments`.
 *
 * Each connection advances through time in windows: `syncedThrough` is the
 * instant up to which payments are stored. A run reads from a little before
 * it (payments settle and refunds attach late, and the upsert makes
 * re-reading free) to at most `WINDOW_DAYS` later, a few windows per run, so
 * a year of history arrives over a handful of runs and never in one long
 * request. A failure leaves `syncedThrough` where it was, records words for
 * the owner in `lastError`, and backs the connection off.
 *
 * Attribution: a payment is credited to a visit only when the checkout
 * carried a session id and that session exists for this site. Anything else
 * is stored with no visit: counted in revenue, shown as unattributed, never
 * guessed. A refund inherits the visit of the payment it reverses, and a
 * payment with no visit of its own inherits the visit of the same provider
 * customer's first attributed payment: a renewal is credited to what brought
 * the subscriber, a fact the provider states, not a guess.
 */
export const HISTORY_DAYS = 365;
export const WINDOW_DAYS = 31;
/** Re-read this far back on every run. */
export const OVERLAP_SECONDS = 6 * 60 * 60;
export const MAX_WINDOWS_PER_RUN = 4;
/** A healthy connection syncs this often. */
export const SYNC_INTERVAL_SECONDS = 10 * 60;

const DAY_MS = 86_400_000;

/** The next stretch of time to read, or null when the connection is up to date. */
export const nextWindow = (
  syncedThrough: Date | null,
  now: Date,
): { from: Date; to: Date; caughtUp: boolean } | null => {
  const start = syncedThrough ?? new Date(now.getTime() - HISTORY_DAYS * DAY_MS);
  if (start.getTime() >= now.getTime()) return null;
  const from = new Date(start.getTime() - (syncedThrough ? OVERLAP_SECONDS * 1000 : 0));
  const to = new Date(Math.min(start.getTime() + WINDOW_DAYS * DAY_MS, now.getTime()));
  return { from, to, caughtUp: to.getTime() === now.getTime() };
};

/** Seconds to wait after `failures` consecutive failed runs: 10 min doubling to a day. */
export const backoffSeconds = (failures: number): number =>
  Math.min(SYNC_INTERVAL_SECONDS * 2 ** Math.max(0, failures), 24 * 60 * 60);

/** A stand-in visitor for a buyer no visit is known for, so buyers can still be counted. */
export const customerVisitor = (websiteId: string, provider: string, customerId: string): string =>
  `c:${crypto.createHash("sha256").update(`${websiteId} ${provider} ${customerId}`).digest("hex").slice(0, 28)}`;

export type PaymentRow = {
  website_id: string;
  provider: string;
  transaction_id: string;
  kind: string;
  timestamp: number;
  session_id: string;
  user_id: string;
  /** `customerVisitor` of the provider's customer id, or empty. */
  customer: string;
  revenue_amount: string;
  revenue_currency: string;
  revenue_source_amount: string;
  revenue_source_currency: string;
  recurring: number;
  refs: string[];
};

/**
 * Pure: provider payments to rows. `sessions` maps the session ids that
 * exist for the site to their visitor; `parents` maps payments already
 * stored to their visit, for refunds; `customers` maps a customer hash to
 * the visit of that customer's first attributed payment already stored.
 */
export const toRows = (
  site: { id: string; currency: string },
  provider: Provider,
  payments: ProviderPayment[],
  rates: RateTable,
  sessions: Map<string, string>,
  parents: Map<string, { sessionId: string; userId: string }>,
  customers: Map<string, { sessionId: string; userId: string }> = new Map(),
): PaymentRow[] => {
  // A refund in the same batch as its payment inherits from the batch, and
  // so does a customer's later payment from their first: payments first,
  // oldest first.
  const inBatch = new Map<string, { sessionId: string; userId: string }>();
  const firstInBatch = new Map<string, { sessionId: string; userId: string }>();
  const rows: PaymentRow[] = [];
  const ordered = [...payments].sort(
    (a, b) => Number(a.kind === "refund") - Number(b.kind === "refund") || a.at.getTime() - b.at.getTime(),
  );

  for (const payment of ordered) {
    const currency = normalizeCurrency(payment.currency);
    if (!currency || !payment.id || !Number.isFinite(payment.amount) || payment.amount === 0) continue;
    const amount = round4(payment.kind === "refund" ? -Math.abs(payment.amount) : Math.abs(payment.amount));

    let sessionId = "";
    let userId = "";
    const claimed = payment.sessionId?.trim();
    if (claimed && sessions.has(claimed)) {
      sessionId = claimed;
      userId = sessions.get(claimed)!;
    } else if (payment.parentId) {
      const parent = inBatch.get(payment.parentId) ?? parents.get(payment.parentId);
      if (parent) ({ sessionId, userId } = parent);
    }
    const customer = payment.customerId ? customerVisitor(site.id, provider, payment.customerId) : "";
    if (!sessionId && customer && payment.kind === "payment") {
      const first = customers.get(customer) ?? firstInBatch.get(customer);
      if (first) ({ sessionId, userId } = first);
    }
    if (!userId) userId = customer;
    if (payment.kind === "payment") {
      inBatch.set(payment.id, { sessionId, userId });
      if (sessionId && customer && !firstInBatch.has(customer)) firstInBatch.set(customer, { sessionId, userId });
    }

    const converted = convert(rates, amount, currency, site.currency);
    rows.push({
      website_id: site.id,
      provider,
      transaction_id: payment.id,
      kind: payment.kind,
      timestamp: Math.floor(payment.at.getTime() / 1000),
      session_id: sessionId,
      user_id: userId,
      customer,
      revenue_amount: (converted ?? amount).toFixed(4),
      revenue_currency: converted === null ? currency : site.currency,
      revenue_source_amount: amount.toFixed(4),
      revenue_source_currency: currency,
      recurring: payment.recurring ? 1 : 0,
      refs: [...new Set(payment.refs.filter(Boolean))].slice(0, 8),
    });
  }
  return rows;
};

type Deps = Pick<AppContext, "prisma" | "clickhouse" | "redis">;

const existingSessions = async (
  clickhouse: Deps["clickhouse"],
  websiteId: string,
  sessionIds: string[],
): Promise<Map<string, string>> => {
  if (sessionIds.length === 0) return new Map();
  const result = await clickhouse.query({
    query: `
      SELECT session_id, any(user_id) AS user_id
      FROM sessions
      WHERE website_id = {websiteId:String} AND session_id IN ({sessionIds:Array(String)})
      GROUP BY session_id
    `,
    query_params: { websiteId, sessionIds },
    format: "JSONEachRow",
  });
  const rows = await result.json<{ session_id: string; user_id: string }>();
  return new Map(rows.map((row) => [row.session_id, row.user_id]));
};

const storedParents = async (
  clickhouse: Deps["clickhouse"],
  websiteId: string,
  provider: string,
  ids: string[],
): Promise<Map<string, { sessionId: string; userId: string }>> => {
  if (ids.length === 0) return new Map();
  const result = await clickhouse.query({
    query: `
      SELECT transaction_id, session_id, user_id
      FROM payments FINAL
      WHERE website_id = {websiteId:String} AND provider = {provider:String}
        AND transaction_id IN ({ids:Array(String)})
    `,
    query_params: { websiteId, provider, ids },
    format: "JSONEachRow",
  });
  const rows = await result.json<{ transaction_id: string; session_id: string; user_id: string }>();
  return new Map(rows.map((row) => [row.transaction_id, { sessionId: row.session_id, userId: row.user_id }]));
};

/** The visit of each customer's first attributed payment already stored. */
const customerVisits = async (
  clickhouse: Deps["clickhouse"],
  websiteId: string,
  provider: string,
  customers: string[],
): Promise<Map<string, { sessionId: string; userId: string }>> => {
  if (customers.length === 0) return new Map();
  const result = await clickhouse.query({
    query: `
      SELECT customer, argMin(session_id, timestamp) AS first_session, argMin(user_id, timestamp) AS first_user
      FROM payments FINAL
      WHERE website_id = {websiteId:String} AND provider = {provider:String}
        AND customer IN ({customers:Array(String)})
        AND kind = 'payment' AND session_id != ''
      GROUP BY customer
    `,
    query_params: { websiteId, provider, customers },
    format: "JSONEachRow",
  });
  // Aliases differ from the columns: ClickHouse would otherwise read the
  // aggregate into the WHERE above and refuse the query.
  const rows = await result.json<{ customer: string; first_session: string; first_user: string }>();
  return new Map(rows.map((row) => [row.customer, { sessionId: row.first_session, userId: row.first_user }]));
};

/** Reads one window from the provider and stores it. Returns the rows written. */
export const syncWindow = async (
  { clickhouse }: Pick<Deps, "clickhouse">,
  site: { id: string; currency: string },
  provider: Provider,
  source: PaymentSource,
  window: { from: Date; to: Date },
  rates: RateTable,
): Promise<number> => {
  const payments = await source.list(window.from, window.to);
  if (payments.length === 0) return 0;

  const unique = (values: Array<string | null | undefined>) =>
    [...new Set(values.map((v) => v?.trim()).filter((v): v is string => Boolean(v)))];
  const [sessions, parents, customers] = await Promise.all([
    existingSessions(clickhouse, site.id, unique(payments.map((p) => p.sessionId))),
    storedParents(clickhouse, site.id, provider, unique(payments.map((p) => p.parentId))),
    customerVisits(
      clickhouse,
      site.id,
      provider,
      unique(payments.map((p) => (p.customerId ? customerVisitor(site.id, provider, p.customerId) : null))),
    ),
  ]);

  const rows = toRows(site, provider, payments, rates, sessions, parents, customers);
  if (rows.length) await clickhouse.insert({ table: "payments", values: rows, format: "JSONEachRow" });
  return rows.length;
};

const whereItFailed = (err: unknown): string => {
  if (!(err instanceof Error)) return "a non-error was thrown";
  const frames = (err.stack ?? "").split("\n").filter((line) => /^\s+at /.test(line)).slice(0, 4);
  return [err.name, ...frames.map((line) => line.trim())].join(" ");
};

export type SyncOutcome = { connectionId: string; ok: boolean; rows: number; error?: string };

/**
 * One tick of the `revenue-sync` job, or one connection on demand
 * (`connectionId`, which ignores the schedule). Database tests MUST pass
 * `scope.websiteIds` and a fake `sourceFor`.
 */
export const runRevenueSync = async (
  ctx: Deps,
  options: {
    scope?: { websiteIds: string[] };
    connectionId?: string;
    now?: Date;
    sourceFor?: (provider: Provider, key: string) => PaymentSource;
  } = {},
): Promise<SyncOutcome[]> => {
  const now = options.now ?? new Date();
  const connections = await ctx.prisma.revenueConnection.findMany({
    where: {
      ...(options.connectionId ? { id: options.connectionId } : {}),
      ...(options.scope ? { websiteId: { in: options.scope.websiteIds } } : {}),
    },
    include: { website: { select: { id: true, currency: true } } },
    orderBy: { createdAt: "asc" },
  });

  const rates = await getRates();
  const outcomes: SyncOutcome[] = [];

  for (const connection of connections) {
    if (!isProvider(connection.provider)) continue;
    const due =
      Boolean(options.connectionId) ||
      !connection.lastSyncAt ||
      now.getTime() - connection.lastSyncAt.getTime() >= backoffSeconds(connection.failures) * 1000 - 5_000;
    if (!due) continue;

    // Claim the run: a second instance that read the same row loses here.
    const claimed = await ctx.prisma.revenueConnection.updateMany({
      where: { id: connection.id, lastSyncAt: connection.lastSyncAt },
      data: { lastSyncAt: now },
    });
    if (claimed.count === 0) continue;

    let rows = 0;
    let syncedThrough = connection.syncedThrough;
    try {
      const source = (options.sourceFor ?? realSourceFor)(connection.provider, decryptSecret(connection.secret));
      for (let i = 0; i < MAX_WINDOWS_PER_RUN; i++) {
        const window = nextWindow(syncedThrough, now);
        if (!window) break;
        rows += await syncWindow(ctx, connection.website, connection.provider, source, window, rates);
        syncedThrough = window.to;
        await ctx.prisma.revenueConnection.update({ where: { id: connection.id }, data: { syncedThrough } });
        if (window.caughtUp) break;
      }
      await ctx.prisma.revenueConnection.update({
        where: { id: connection.id },
        data: { lastError: null, failures: 0 },
      });
      if (rows) await forgetRevenueSeen(ctx, connection.websiteId);
      outcomes.push({ connectionId: connection.id, ok: true, rows });
    } catch (err) {
      // Only a ProviderError's message is written for the owner. Anything
      // else is our own bug and could carry request details, so the log gets
      // its type and where it was thrown, never its message.
      const message = err instanceof ProviderError ? err.message : "The sync failed unexpectedly.";
      if (!(err instanceof ProviderError)) console.error(`[revenue-sync] ${connection.id} failed: ${whereItFailed(err)}`);
      await ctx.prisma.revenueConnection.update({
        where: { id: connection.id },
        data: { lastError: message, failures: { increment: 1 } },
      });
      if (rows) await forgetRevenueSeen(ctx, connection.websiteId);
      outcomes.push({ connectionId: connection.id, ok: false, rows, error: message });
    }
  }
  return outcomes;
};
