import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

/**
 * Everything a plan grants, as one validated object.
 *
 * Limits are integers, features are booleans. Application code asks
 * `getLimit(ents, "sites")` or `hasFeature(ents, "funnels")` and never looks at
 * a plan name or id. Adding a capability means adding a key here and a value to
 * every plan in plans.config.ts; the catalog test fails until both are done.
 */
export const EntitlementsSchema = Type.Object(
  {
    // Limits
    sites: Type.Integer({ minimum: 0 }),
    events_per_period: Type.Integer({ minimum: 0 }),
    retention_days: Type.Integer({ minimum: 1 }),
    team_members: Type.Integer({ minimum: 1 }),
    // Uptime monitoring (core/uptime): how many monitors an account may run
    // across all its sites, and how often each may check. The frequency is
    // written as checks per hour so that, like every other limit, a higher
    // number is the better plan; the shortest interval is 3600 / this.
    uptime_monitors: Type.Integer({ minimum: 0 }),
    uptime_checks_per_hour: Type.Integer({ minimum: 1, maximum: 60 }),

    // Features. Enforced at the API by `requireEntitlement` (see
    // entitlements/entitlement.guard.ts): funnels, journeys, search_console,
    // exports (the CSV export endpoint) and api_access (bearer API keys, checked
    // on creation and on every use in core/auth/api-keys.service.ts).
    // team_members is enforced by inviteMember (core/website/members.service.ts).
    // realtime, goals, public_dashboards and custom_events are true on every
    // plan today and are not gated.
    realtime: Type.Boolean(),
    goals: Type.Boolean(),
    funnels: Type.Boolean(),
    journeys: Type.Boolean(),
    search_console: Type.Boolean(),
    public_dashboards: Type.Boolean(),
    custom_events: Type.Boolean(),
    api_access: Type.Boolean(),
    exports: Type.Boolean(),
  },
  { additionalProperties: false },
);

export type Entitlements = Static<typeof EntitlementsSchema>;

/**
 * "Unlimited" for a count limit (sites, team members). Limits stay integers so
 * every comparison, the legacy `websiteLimit` column and the stored JSON keep
 * working unchanged; a value at or above this is rendered as "Unlimited"
 * instead of a number. Both front ends carry the same threshold
 * (apps/app shared/lib/format.ts, apps/web lib/plans.ts): change them together.
 */
export const UNLIMITED = 1_000_000;
export const isUnlimited = (limit: number): boolean => limit >= UNLIMITED;
/** A count limit (sites, team members) as text. Never for events: a million events is a number. */
export const formatLimit = (limit: number): string => (isUnlimited(limit) ? "Unlimited" : String(limit));

export type LimitKey =
  | "sites"
  | "events_per_period"
  | "retention_days"
  | "team_members"
  | "uptime_monitors"
  | "uptime_checks_per_hour";
export type FeatureKey = Exclude<keyof Entitlements, LimitKey>;

/**
 * The most restrictive grant possible. Used when a plan row carries invalid or
 * missing JSON so a bad seed degrades to "nothing extra" instead of "everything".
 */
export const MINIMAL_ENTITLEMENTS: Entitlements = {
  sites: 1,
  events_per_period: 0,
  retention_days: 30,
  team_members: 1,
  uptime_monitors: 0,
  uptime_checks_per_hour: 1,
  realtime: false,
  goals: false,
  funnels: false,
  journeys: false,
  search_console: false,
  public_dashboards: false,
  custom_events: false,
  api_access: false,
  exports: false,
};

export const isValidEntitlements = (value: unknown): value is Entitlements =>
  Value.Check(EntitlementsSchema, value);

export const entitlementErrors = (value: unknown): string[] =>
  [...Value.Errors(EntitlementsSchema, value)].map(
    (e) => `${e.path || "/"}: ${e.message}`,
  );

/** Parse a stored JSON value, falling back to the minimal grant if invalid. */
export const parseEntitlements = (value: unknown): Entitlements =>
  isValidEntitlements(value) ? value : MINIMAL_ENTITLEMENTS;

export const getLimit = (ents: Entitlements, key: LimitKey): number => ents[key];

export const hasFeature = (ents: Entitlements, key: FeatureKey): boolean =>
  ents[key];
