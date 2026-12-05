import { Check } from "lucide-react";

import { Button } from "../../../shared/components/ui/button";
import { Card, CardContent } from "../../../shared/components/ui/card";
import { formatCount, formatLimit, formatMoney, formatRetention } from "../../../shared/lib/format";
import type { LifetimeOffer } from "../types";

/**
 * The lifetime plan: one payment instead of a subscription. Every number
 * (price, seats left, what is included) is the server's, including the
 * counter, which is the real count of seats sold and held, not a prop.
 */
export default function LifetimeCard({
  offer,
  onBuy,
  busy,
  disabledReason,
  error,
}: {
  offer: LifetimeOffer;
  onBuy: () => void;
  busy: boolean;
  /** Why this account cannot buy it right now, if it cannot. */
  disabledReason: string | null;
  error: string | null;
}) {
  const e = offer.entitlements;
  const current = offer.current;
  const next = current ? offer.tiers.find((t) => t.tier > current.tier && t.seatsLeft > 0) : undefined;

  const included = [
    `${formatCount(e.events_per_period)} events a month`,
    `${formatLimit(e.sites)} websites`,
    `${formatLimit(e.team_members)} team seats`,
    `${formatRetention(e.retention_days)} of history`,
    `${e.uptime_monitors} uptime monitors`,
    "Every feature, and the ones we add later",
  ];

  return (
    <Card className="border-brand">
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-medium">
              {offer.planName}: pay once, keep it
              <span className="ml-2 rounded bg-primary-soft px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-brand-ink">
                {offer.totalSeats} seats only
              </span>
            </h2>
            <p className="text-sm text-text-secondary">
              One payment instead of a subscription, for as long as Webyz runs. No renewal, no overage bill: if a month
              goes over the allowance, collection pauses until the next month.
            </p>
          </div>
          <div className="text-right">
            {current ? (
              <>
                <div className="text-2xl font-semibold tabular-nums">{formatMoney(current.priceCents)}</div>
                <div className="text-xs text-text-muted">once, plus tax where it applies</div>
              </>
            ) : (
              <div className="text-sm font-medium text-text-secondary">Sold out</div>
            )}
          </div>
        </div>

        <ul className="grid gap-1.5 text-sm sm:grid-cols-2">
          {included.map((line) => (
            <li key={line} className="flex items-center gap-2">
              <Check className="h-3.5 w-3.5 shrink-0 text-success" />
              {line}
            </li>
          ))}
        </ul>

        {current && (
          <div className="space-y-1.5">
            <div className="h-1.5 overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/10">
              <div className="h-full rounded-full bg-brand" style={{ width: `${(offer.seatsTaken / offer.totalSeats) * 100}%` }} />
            </div>
            <p className="text-xs text-text-muted">
              {offer.seatsTaken} of {offer.totalSeats} seats taken. {current.seatsLeftInTier} left at{" "}
              {formatMoney(current.priceCents)}
              {next ? `, then ${formatMoney(next.priceCents)}.` : "; these are the last ones."}
            </p>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={onBuy} disabled={busy || !current || !offer.purchasable || disabledReason !== null}>
            {busy ? "Opening checkout..." : current ? `Buy for ${formatMoney(current.priceCents)}` : "Sold out"}
          </Button>
          <span className="text-xs text-text-muted">
            {disabledReason ??
              (current && !offer.purchasable
                ? "Not on sale yet."
                : `Full refund within ${offer.refundDays} days. Your data can be exported, and Webyz is open source, so you can always self-host.`)}
          </span>
        </div>
        {error && <p className="text-sm text-danger">{error}</p>}
      </CardContent>
    </Card>
  );
}
