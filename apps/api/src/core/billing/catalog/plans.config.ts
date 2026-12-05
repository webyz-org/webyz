import { UNLIMITED, type Entitlements } from "./entitlements.schema.js";
import type { PlanCode } from "./billing.config.js";

/**
 * The plan catalog. This file is the only place plan limits, prices and
 * entitlements are written down. `prisma/seed.ts` copies it into the `plans`
 * table, the API serves that table, and both front ends render from the API.
 *
 * These are the approved prices (9 Sep 2026); BILLING_CONFIG.pricingFinal says
 * so. A change here is a pricing decision: the seed rewrites the plans table,
 * but existing provider prices are immutable once sold, so the Paddle setup
 * script creates a new price and repoints the row rather than editing one.
 *
 * Limits and features were reset on 5 Dec 2026 with the retirement of the Free
 * plan on the hosted product: every paid plan carries every feature, and plans
 * differ only in volume (events, sites, seats, history, monitors). Prices did
 * not change, so no provider price is touched. The free row is unchanged: it is
 * the fallback every ended plan lands on, and still a real plan on any install
 * that keeps FREE_PLAN on.
 *
 * Money is in cents. overagePricePer1k null means a hard limit (no overage,
 * traffic pauses at the limit). A number means pay as you go up to the spend cap.
 */
export type PlanDefinition = {
  code: PlanCode;
  name: string;
  description: string;
  monthlyPrice: number;
  overagePricePer1k: number | null;
  isPublic: boolean;
  /**
   * Bought once, not subscribed to (core/billing/lifetime). Its price is the
   * tier list in BILLING_CONFIG.lifetime, so monthlyPrice is 0 here, and it is
   * a hard limit like the free plan: no card on file means no overage.
   */
  lifetime?: boolean;
  entitlements: Entitlements;
};

export const PLAN_CATALOG: readonly PlanDefinition[] = [
  {
    code: "free",
    name: "Free",
    description: "For personal sites and trying Webyz out. Pauses at the limit, never bills.",
    monthlyPrice: 0,
    overagePricePer1k: null,
    isPublic: true,
    entitlements: {
      sites: 1,
      events_per_period: 20_000,
      retention_days: 90,
      team_members: 1,
      uptime_monitors: 1,
      uptime_checks_per_hour: 12,
      realtime: true,
      goals: true,
      funnels: false,
      journeys: false,
      search_console: false,
      public_dashboards: true,
      custom_events: true,
      api_access: false,
      exports: false,
    },
  },
  {
    code: "starter",
    name: "Starter",
    description: "For freelancers and small sites. Every feature, ten websites.",
    monthlyPrice: 900,
    overagePricePer1k: 3,
    isPublic: true,
    entitlements: {
      sites: 10,
      events_per_period: 250_000,
      retention_days: 730,
      team_members: 3,
      uptime_monitors: 10,
      uptime_checks_per_hour: 60,
      realtime: true,
      goals: true,
      funnels: true,
      journeys: true,
      search_console: true,
      public_dashboards: true,
      custom_events: true,
      api_access: true,
      exports: true,
    },
  },
  {
    code: "growth",
    name: "Growth",
    description: "For growing businesses that need more traffic, sites and seats.",
    monthlyPrice: 1_900,
    overagePricePer1k: 2,
    isPublic: true,
    entitlements: {
      sites: 30,
      events_per_period: 1_000_000,
      retention_days: 1_095,
      team_members: 10,
      uptime_monitors: 30,
      uptime_checks_per_hour: 60,
      realtime: true,
      goals: true,
      funnels: true,
      journeys: true,
      search_console: true,
      public_dashboards: true,
      custom_events: true,
      api_access: true,
      exports: true,
    },
  },
  {
    code: "business",
    name: "Business",
    description: "For teams running many high traffic sites.",
    monthlyPrice: 4_900,
    overagePricePer1k: 1,
    isPublic: true,
    entitlements: {
      sites: UNLIMITED,
      events_per_period: 5_000_000,
      retention_days: 1_825,
      team_members: UNLIMITED,
      uptime_monitors: 100,
      uptime_checks_per_hour: 60,
      realtime: true,
      goals: true,
      funnels: true,
      journeys: true,
      search_console: true,
      public_dashboards: true,
      custom_events: true,
      api_access: true,
      exports: true,
    },
  },
  {
    code: "founder",
    name: "Founder",
    description: "Pay once, keep Webyz for good. Every feature, for the first 100 customers.",
    monthlyPrice: 0,
    overagePricePer1k: null,
    // Not a card in the subscription grid: it is offered on its own, with a
    // seat counter, by GET /plans `billing.lifetime`.
    isPublic: false,
    lifetime: true,
    entitlements: {
      sites: 10,
      events_per_period: 500_000,
      retention_days: 730,
      team_members: 5,
      uptime_monitors: 20,
      uptime_checks_per_hour: 60,
      realtime: true,
      goals: true,
      funnels: true,
      journeys: true,
      search_console: true,
      public_dashboards: true,
      custom_events: true,
      api_access: true,
      exports: true,
    },
  },
];
