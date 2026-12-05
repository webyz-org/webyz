export type Plan = {
  id: string;
  name: string;
  description: string | null;
  monthlyPrice: number; // cents
  yearlyPrice: number; // cents
  eventLimit: number;
  /** Cents per 1,000 overage events; null means a hard limit. */
  overagePricePer1k: number | null;
  /** Deprecated mirror of overagePricePer1k * 100. */
  extraPricePer100k: number | null;
  dataRetentionDays: number;
  websiteLimit: number;
  isFree: boolean;
  isActive: boolean;
  isPublic: boolean;
  // Public provider price ids. Null until the plan is wired up at the payment
  // provider, and a plan without one cannot be purchased yet.
  providerPriceMonthlyId: string | null;
  providerPriceYearlyId: string | null;
  /** From the API: provider configured and a price id present. */
  purchasable: boolean;
  sortOrder: number;
  entitlements: {
    sites: number;
    events_per_period: number;
    retention_days: number;
    team_members: number;
    uptime_monitors: number;
    uptime_checks_per_hour: number;
    realtime: boolean;
    goals: boolean;
    funnels: boolean;
    journeys: boolean;
    search_console: boolean;
    public_dashboards: boolean;
    custom_events: boolean;
    api_access: boolean;
    exports: boolean;
  };
};

export type InvoiceRow = {
  id: string;
  number: string | null;
  status: string;
  reason: string | null;
  createdAt: string;
  totalCents: number;
  amountPaidCents: number;
  currency: string;
  hostedUrl: string | null;
  pdfUrl: string | null;
};

/** GET /billing/usage. Everything derived server side; the UI only renders. */
export type UsageSummary = {
  /** The account owns a lifetime purchase, whatever plan it is on right now. */
  ownsLifetime?: boolean;
  plan: {
    id: string;
    code: string;
    name: string;
    isFree: boolean;
    /** The lifetime plan: bought once, nothing renews, nothing is billed. */
    isLifetime?: boolean;
    overagePricePer1k: number | null;
    /** What the plan includes. The API enforces it; the UI only uses it to hide and explain. */
    entitlements: Plan["entitlements"];
  };
  subscription: {
    id: string;
    status: string;
    billingCycle: "MONTHLY" | "YEARLY";
    cancelAtPeriodEnd: boolean;
    cancelAt: string | null;
    trialEndsAt: string | null;
    graceEndsAt: string | null;
    /** True when a subscription exists at the provider to change or cancel. */
    isProviderBacked: boolean;
  } | null;
  access: {
    /** NO_PLAN: the free plan is retired and the trial or paid plan has ended. */
    state: "FREE" | "TRIAL" | "PAID" | "GRACE" | "RESTRICTED" | "ENDED" | "NO_PLAN";
    ingestAllowed: boolean;
    /** False once a no-plan account's read-only period is over. */
    dashboardAllowed: boolean;
    reason: string | null;
    until: string | null;
    /** NO_PLAN only: when the dashboards lock and when the sites are deleted. */
    readOnlyUntil?: string | null;
    deleteAt?: string | null;
  };
  pendingChange: { planId: string; planName: string; billingCycle: "MONTHLY" | "YEARLY"; effectiveAt: string } | null;
  trial: {
    planName: string;
    startsAt: string | null;
    endsAt: string;
    daysRemaining: number;
    fallbackPlanName: string;
    /** Set when there is no free plan to fall back to. */
    noPlanAfter?: { readOnlyDays: number; deleteAfterDays: number } | null;
  } | null;
  spendCap: {
    applies: boolean;
    capCents: number | null;
    minCents: number | null;
    maxCents: number | null;
    defaultCents: number | null;
    isDefault: boolean;
    pendingCents: number | null;
    monthlyBaseCents: number;
  };
  sites: {
    limit: number;
    active: number;
    inactive: { id: string; domain: string; reason: string | null }[];
  };
  base: {
    cycle: "MONTHLY" | "YEARLY";
    priceCents: number;
    monthlyEquivalentCents: number;
    periodStart: string | null;
    periodEnd: string | null;
  };
  period: { start: string | null; end: string | null; elapsedPercent: number };
  usage: {
    totalEvents: number;
    includedEvents: number;
    overageEvents: number;
    remainingIncluded: number;
    usageRatio: number | null;
    overageUnits: number;
    overageCents: number;
    currentBillCents: number;
    periodChargesCents: number;
    isPayAsYouGo: boolean;
    spendCapCents: number | null;
    capRemainingCents: number | null;
    capReached: boolean;
    capApproaching: boolean;
    projectedEvents: number;
    projectedBillCents: number;
    lastComputedAt: string | null;
  };
};

export type CurrentPlan = {
  plan: Plan;
  subscription: {
    id: string;
    status: string;
    billingCycle: "MONTHLY" | "YEARLY";
    currentPeriodStart: string | null;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
  } | null;
  usage: {
    totalEvents: number;
    eventLimit: number;
    periodStart: string | null;
    periodEnd: string | null;
  };
};

export type ChangePreview = {
  kind: "upgrade" | "downgrade" | "same";
  effective: "now" | "base_period_end";
  effectiveAt: string | null;
  from: { planId: string; code: string; name: string; cycle: "MONTHLY" | "YEARLY"; priceCents: number };
  to: { planId: string; code: string; name: string; cycle: "MONTHLY" | "YEARLY"; priceCents: number };
  diff: {
    limits: { key: string; label: string; from: number; to: number }[];
    featuresGained: { key: string; label: string }[];
    featuresLost: { key: string; label: string }[];
  };
  sites: { total: number; limitAfter: number; wouldGoInactive: { id: string; domain: string }[]; wouldReactivate: { id: string; domain: string }[] };
  notes: string[];
};

export type CancelPreview = {
  accessUntil: string | null;
  cycle: "MONTHLY" | "YEARLY";
  planName: string;
  fallbackPlanName: string;
  fallback: { sites: number; eventsPerPeriod: number; retentionDays: number };
  sitesThatWouldGoInactive: { id: string; domain: string }[];
  featuresLost: { key: string; label: string }[];
  noPlanAfter?: { readOnlyDays: number; deleteAfterDays: number } | null;
  notes: string[];
};

/**
 * The lifetime plan as `GET /plans` offers it (`meta.lifetime`): one payment,
 * sold in price tiers with a fixed number of seats. Every number is the
 * server's; the page computes nothing.
 */
export type LifetimeOffer = {
  planName: string;
  planDescription: string | null;
  entitlements: Plan["entitlements"];
  currency: string;
  refundDays: number;
  purchasable: boolean;
  totalSeats: number;
  seatsTaken: number;
  seatsLeft: number;
  /** Null when every seat is sold. */
  current: { tier: number; priceCents: number; seatsLeftInTier: number } | null;
  tiers: { tier: number; priceCents: number; seats: number; seatsLeft: number }[];
};
