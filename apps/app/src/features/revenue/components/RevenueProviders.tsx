import { useState } from "react";

import { Button } from "../../../shared/components/ui/button";
import { Card, CardContent } from "../../../shared/components/ui/card";
import { Field } from "../../../shared/components/Field";
import { MARKETING_URL } from "../../../config/env";
import { useRevenueConnectionMutations, useRevenueConnections } from "../hooks/useRevenueConnections";
import type { RevenueConnection, RevenueProvider } from "../types";

const GUIDE = MARKETING_URL ? `${MARKETING_URL}/docs/tracker#payment-providers` : undefined;

/** What to create at each provider, in the provider's own words. */
const HELP: Record<RevenueProvider, { placeholder: string; steps: string }> = {
  stripe: {
    placeholder: "rk_live_...",
    steps:
      "In Stripe, open Developers, API keys, and create a restricted key with Read access to Charges and Refunds, Payment Disputes, and Checkout Sessions, and nothing else.",
  },
  paddle: {
    placeholder: "pdl_live_apikey_...",
    steps:
      "In Paddle, open Developer tools, Authentication, and create an API key with Read access to Transactions and Adjustments, and nothing else.",
  },
};

const errorText = (error: unknown): string =>
  (error as { message?: string } | null)?.message ?? "Something went wrong. Try again.";

const when = (iso: string | null): string => {
  if (!iso) return "not yet";
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
};

const statusLine = (connection: RevenueConnection): string => {
  if (connection.status === "importing") {
    return connection.syncedThrough
      ? `Importing history, up to ${new Date(connection.syncedThrough).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })} so far`
      : "Importing the last 12 months";
  }
  return `Last checked ${when(connection.lastSyncAt)}`;
};

/** "12 of 40 payments in the last 30 days credited to a visit (30%)", and what to do when it is none. */
const attributionLine = (connection: RevenueConnection): { text: string; warn: boolean } | null => {
  const a = connection.attribution;
  if (!a || a.payments === 0) return null;
  const share = Math.round((a.attributed / a.payments) * 100);
  const text = `${a.attributed} of ${a.payments} payment${a.payments === 1 ? "" : "s"} in the last ${a.days} days credited to a visit (${share}%).`;
  return a.attributed === 0
    ? { text: `${text} Your checkout is not passing the visit's id, so no payment has a source.`, warn: true }
    : { text, warn: false };
};

/**
 * Payment providers: paste a read-only key and payments, renewals and
 * refunds are pulled in, so revenue no longer depends on the confirmation
 * page loading. The key goes to the server once and is never shown again.
 */
export default function RevenueProviders({ siteId }: { siteId: string }) {
  const { data, isLoading, error } = useRevenueConnections(siteId);
  const { connect, disconnect, sync } = useRevenueConnectionMutations(siteId);
  const [open, setOpen] = useState<RevenueProvider | null>(null);
  const [key, setKey] = useState("");
  const [confirming, setConfirming] = useState<RevenueProvider | null>(null);

  const close = () => {
    setOpen(null);
    setKey("");
    connect.reset();
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!open || !key.trim()) return;
    connect.mutate({ provider: open, key: key.trim() }, { onSuccess: close });
  };

  return (
    <Card>
      <CardContent className="space-y-4">
        <div>
          <h2 className="font-medium">Payment providers</h2>
          <p className="text-sm text-text-muted">
            Connect Stripe or Paddle and every payment, renewal and refund is counted, including the ones whose
            confirmation page never loaded. A payment is credited to a source when the checkout carried the
            visit's id; the rest are counted and shown as unattributed.{" "}
            {GUIDE && (
              <a href={GUIDE} target="_blank" rel="noreferrer" className="text-brand-ink underline">
                How to pass the visit's id
              </a>
            )}
          </p>
        </div>

        {isLoading && <p className="text-sm text-text-muted">Loading...</p>}
        {error && <p className="text-sm text-danger">{errorText(error)}</p>}

        {data && !data.canStoreKeys && (
          <p className="rounded-lg border border-border bg-bg px-3 py-2.5 text-sm text-text-muted">
            This server cannot store a provider key yet: <code>ENCRYPTION_KEY</code> is not set. Generate one with{" "}
            <code>openssl rand -hex 32</code>, set it and restart.
          </p>
        )}

        {data && (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {data.providers.map(({ provider, name }) => {
              const connection = data.connections.find((c) => c.provider === provider);
              const attribution = connection ? attributionLine(connection) : null;
              const busy =
                (sync.isPending && sync.variables === provider) ||
                (disconnect.isPending && disconnect.variables === provider);
              return (
                <li key={provider} className="space-y-3 px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-sm font-medium">
                        {name}
                        {connection && (
                          <span
                            className={
                              "rounded-full px-2 py-0.5 text-[11px] font-medium " +
                              (connection.status === "error"
                                ? "bg-danger/10 text-danger"
                                : connection.status === "importing"
                                  ? "bg-primary-soft text-brand-ink"
                                  : "bg-success/10 text-success")
                            }
                          >
                            {connection.status === "error"
                              ? "Needs attention"
                              : connection.status === "importing"
                                ? "Importing"
                                : "Connected"}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-text-muted">
                        {connection
                          ? `${connection.account} · key ending ${connection.keyHint} · ${statusLine(connection)}`
                          : "Not connected"}
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      {connection ? (
                        confirming === provider ? (
                          <>
                            <span className="text-xs text-text-muted">Remove its payments from this site?</span>
                            <Button
                              size="sm"
                              variant="destructive"
                              disabled={busy}
                              onClick={() => disconnect.mutate(provider, { onSettled: () => setConfirming(null) })}
                            >
                              {disconnect.isPending ? "Disconnecting..." : "Disconnect"}
                            </Button>
                            <Button size="sm" variant="outline" onClick={() => setConfirming(null)} disabled={busy}>
                              Keep
                            </Button>
                          </>
                        ) : (
                          <>
                            <Button size="sm" variant="outline" disabled={busy} onClick={() => sync.mutate(provider)}>
                              {sync.isPending && sync.variables === provider ? "Syncing..." : "Sync now"}
                            </Button>
                            <Button size="sm" variant="outline" disabled={busy} onClick={() => setOpen(provider)}>
                              Replace key
                            </Button>
                            <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirming(provider)}>
                              Disconnect
                            </Button>
                          </>
                        )
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!data.canStoreKeys}
                          onClick={() => setOpen(provider)}
                        >
                          Connect
                        </Button>
                      )}
                    </div>
                  </div>

                  {connection && attribution && (
                    <p className={"text-xs " + (attribution.warn ? "text-danger" : "text-text-muted")}>
                      {attribution.text}{" "}
                      {attribution.warn && GUIDE && (
                        <a href={GUIDE} target="_blank" rel="noreferrer" className="underline">
                          How to pass it
                        </a>
                      )}
                    </p>
                  )}
                  {connection?.error && <p className="text-sm text-danger">{connection.error}</p>}
                  {sync.error && sync.variables === provider && (
                    <p className="text-sm text-danger">{errorText(sync.error)}</p>
                  )}
                  {disconnect.error && disconnect.variables === provider && (
                    <p className="text-sm text-danger">{errorText(disconnect.error)}</p>
                  )}

                  {open === provider && (
                    <form onSubmit={submit} className="space-y-3" autoComplete="off">
                      <p className="text-sm text-text-muted">{HELP[provider].steps}</p>
                      <Field
                        label={`${name} API key`}
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        placeholder={HELP[provider].placeholder}
                        value={key}
                        onChange={(e) => setKey(e.target.value)}
                        helperText="Stored encrypted and never shown again. Webyz only reads; it cannot charge, refund or change anything with a read-only key."
                      />
                      {connect.error && <p className="text-sm text-danger">{errorText(connect.error)}</p>}
                      <div className="flex items-center gap-2">
                        <Button type="submit" size="sm" disabled={connect.isPending || !key.trim()}>
                          {connect.isPending ? "Checking the key..." : connection ? "Replace key" : "Connect"}
                        </Button>
                        <Button type="button" size="sm" variant="outline" onClick={close} disabled={connect.isPending}>
                          Cancel
                        </Button>
                      </div>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
