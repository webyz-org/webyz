/**
 * The lifetime offer's arithmetic, with no database in it.
 *
 * The offer is a fixed number of seats sold in price tiers, in order: tier 1
 * until its seats are gone, then tier 2, and so on. A seat is taken by a paid
 * purchase and held by an open checkout (a reservation that has not expired),
 * so the price a customer is shown is the price they pay and the counter the
 * pricing page shows is the real one. A refund gives the seat back, which can
 * reopen a cheaper tier: the counter says what is left, it is not a ratchet.
 */

export type LifetimeTierRow = { tier: number; seats: number; priceCents: number };

export type LifetimeOffer = {
  /** Seats across every tier. */
  totalSeats: number;
  /** Seats paid for or held by an open checkout. */
  seatsTaken: number;
  seatsLeft: number;
  /** The tier the next seat is sold from, or null when the offer is sold out. */
  current: { tier: number; priceCents: number; seatsLeftInTier: number } | null;
  /** Every tier with what is left of it, for the pricing page. */
  tiers: { tier: number; priceCents: number; seats: number; seatsLeft: number }[];
};

/** Tiers in selling order, ignoring ones with no seats. */
const ordered = (tiers: readonly LifetimeTierRow[]) =>
  [...tiers].filter((t) => t.seats > 0).sort((a, b) => a.tier - b.tier);

/**
 * What is on offer given how many seats are taken. Seats fill tiers in order,
 * whatever tier each purchase actually paid: a refund in tier 1 after tier 2
 * opened frees a tier 1 seat.
 */
export const lifetimeOffer = (tiers: readonly LifetimeTierRow[], seatsTaken: number): LifetimeOffer => {
  const list = ordered(tiers);
  const totalSeats = list.reduce((sum, t) => sum + t.seats, 0);
  const taken = Math.max(0, Math.min(seatsTaken, totalSeats));

  let remaining = taken;
  const breakdown = list.map((t) => {
    const used = Math.min(remaining, t.seats);
    remaining -= used;
    return { tier: t.tier, priceCents: t.priceCents, seats: t.seats, seatsLeft: t.seats - used };
  });
  const open = breakdown.find((t) => t.seatsLeft > 0) ?? null;

  return {
    totalSeats,
    seatsTaken: taken,
    seatsLeft: totalSeats - taken,
    current: open ? { tier: open.tier, priceCents: open.priceCents, seatsLeftInTier: open.seatsLeft } : null,
    tiers: breakdown,
  };
};

/**
 * Whether money given back on a purchase ends it. A full refund or a standing
 * chargeback does; a partial refund (a goodwill credit, a tax correction) does
 * not, because the customer still paid for the plan.
 */
export const isFullyRefunded = (
  paidCents: number,
  state: { refundedCents: number; chargedBack: boolean },
): boolean => state.chargedBack || (paidCents > 0 && state.refundedCents >= paidCents);
