import { APP_URL, GITHUB_URL, SIGNUP_URL } from "../../config/site";
import { compact, isUnlimited, money, type LifetimeOffer as Offer } from "../../lib/plans";
import { ButtonLink, Ico } from "./ui";

/**
 * The one-payment plan on /pricing. Every number is read from the API with the
 * plan list, including the seat counter, which is the count of seats actually
 * sold or held in an open checkout. Nothing here is a marketing figure.
 */

const count = (n: number, many: string) => (isUnlimited(n) ? `Unlimited ${many}` : `${n} ${many}`);

const years = (days: number) => (days % 365 === 0 ? `${days / 365} year${days === 365 ? "" : "s"}` : `${days} days`);

export default function LifetimeOffer({ offer }: { offer: Offer }) {
  const e = offer.entitlements;
  const current = offer.current;
  const next = current ? offer.tiers.find((t) => t.tier > current.tier && t.seatsLeft > 0) : undefined;
  const taken = Math.round((offer.seatsTaken / offer.totalSeats) * 100);

  const included = [
    `${compact(e.events_per_period)} events per month`,
    count(e.sites, "websites"),
    count(e.team_members, "team seats"),
    `${years(e.retention_days)} of history`,
    `${e.uptime_monitors} uptime monitors`,
    "Every feature, and the ones we add later",
  ];

  return (
    <div className="rounded-xl border border-border bg-surface p-7 sm:p-9">
      <div className="grid gap-8 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="text-[20px] font-medium">{offer.planName}: pay once, keep it</h3>
            <span className="rounded-md bg-primary-soft px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-brand-ink">
              {offer.totalSeats} seats, then closed
            </span>
          </div>
          <p className="mt-2 max-w-[38rem] text-[15px] leading-relaxed text-text-secondary">
            One payment instead of a subscription, for as long as Webyz runs. There is nothing to renew and no usage
            bill: if a month goes over the allowance, collection pauses until the next month, and we email you before
            it does.
          </p>

          <ul className="mt-6 grid gap-2.5 text-[14px] text-text-secondary sm:grid-cols-2">
            {included.map((line) => (
              <li key={line} className="flex items-center gap-2.5">
                <Ico name="check" className="h-3.5 w-3.5 shrink-0 text-success" />
                {line}
              </li>
            ))}
          </ul>

          <p className="mt-6 max-w-[38rem] text-[13.5px] leading-relaxed text-muted">
            What lifetime means, plainly: the life of the hosted service, on these limits. If it is not for you, ask
            within {offer.refundDays} days and the payment is refunded in full. Your data exports at any time, and
            Webyz is{" "}
            <a href={GITHUB_URL} className="underline hover:text-ink">
              open source
            </a>
            , so you can always run it yourself.
          </p>
        </div>

        <div className="flex flex-col lg:col-span-4 lg:col-start-9">
          {current ? (
            <>
              <div className="flex items-baseline gap-1.5">
                <span className="display text-[40px] text-ink">{money(current.priceCents)}</span>
                <span className="text-[14px] text-muted">once</span>
              </div>
              <p className="mt-1 text-[13px] text-muted">Tax is added at checkout where it applies.</p>

              <div
                className="mt-6 h-1.5 overflow-hidden rounded-full bg-border"
                role="img"
                aria-label={`${offer.seatsTaken} of ${offer.totalSeats} seats taken`}
              >
                <div className="h-full rounded-full bg-brand" style={{ width: `${taken}%` }} />
              </div>
              <p className="mt-2 text-[13px] text-text-secondary">
                {offer.seatsTaken} of {offer.totalSeats} seats taken. {current.seatsLeftInTier} left at{" "}
                {money(current.priceCents)}
                {next ? `, then ${money(next.priceCents)}.` : "; these are the last ones."}
              </p>

              <ButtonLink href={offer.purchasable ? `${APP_URL}/settings/billing` : SIGNUP_URL} className="mt-6 w-full">
                {offer.purchasable ? `Get ${offer.planName}` : "Start with the free trial"}
              </ButtonLink>
              <p className="mt-2 text-[12.5px] text-muted">
                {offer.purchasable
                  ? "You buy it from the billing page of your account; sign up first if you do not have one."
                  : "Not on sale yet. Start a trial and buy it from your billing page when it opens."}
              </p>
            </>
          ) : (
            <>
              <div className="display text-[28px] text-ink">Sold out</div>
              <p className="mt-2 text-[14px] text-text-secondary">
                All {offer.totalSeats} seats are taken. The monthly and yearly plans above are how to get Webyz now.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
