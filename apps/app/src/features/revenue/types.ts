export type RevenueProvider = "stripe" | "paddle";

export type RevenueConnection = {
  provider: RevenueProvider;
  name: string;
  /** What the provider calls the account, e.g. "Stripe (test mode)". */
  account: string;
  /** The last four characters of the stored key; the key itself is never returned. */
  keyHint: string;
  connectedAt: string;
  lastSyncAt: string | null;
  syncedThrough: string | null;
  /** `importing` while the first year of history is still arriving. */
  status: "ok" | "importing" | "error";
  error: string | null;
  /** Payments in the last `days` days and how many were credited to a visit; null if it could not be counted. */
  attribution: { days: number; payments: number; attributed: number } | null;
};

export type RevenueConnections = {
  providers: { provider: RevenueProvider; name: string }[];
  /** False when the server has no ENCRYPTION_KEY and so cannot hold a key. */
  canStoreKeys: boolean;
  connections: RevenueConnection[];
};
