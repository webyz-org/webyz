import path from "node:path";
import dotenv from "dotenv";
dotenv.config();

import { parseTrustProxy } from "./trust-proxy.js";
import { listEnv } from "./list-env.js";

const bool = (v: string | undefined, fallback = false) =>
  v === undefined ? fallback : v === "true" || v === "1";

export const NODE_ENV = process.env.NODE_ENV || "development";
export const IS_PROD = NODE_ENV === "production";
export const PORT = Number(process.env.PORT) || 3042;
export const LOG_LEVEL = process.env.LOG_LEVEL ?? "info";

/**
 * Which proxies may set the client address; see config/trust-proxy.ts. Throws
 * at boot in production when unset, because both defaults are wrong there.
 */
export const TRUST_PROXY = parseTrustProxy(process.env.TRUST_PROXY, IS_PROD);

/**
 * REGISTRATION=open lets anyone sign up (the hosted product). Anything else
 * closes signups after the first account exists (the self-host default); see
 * core/auth/registration.ts.
 */
export const REGISTRATION_OPEN = (process.env.REGISTRATION ?? "open").trim().toLowerCase() === "open";

export const DATABASE_URL = process.env.DATABASE_URL!;

// Single source of truth for ClickHouse. CLICKHOUSE_HOST is accepted as a
// legacy alias so existing .env files keep working.
export const CLICKHOUSE_URL =
  process.env.CLICKHOUSE_URL ||
  process.env.CLICKHOUSE_HOST ||
  "http://localhost:8123";
export const CLICKHOUSE_USER = process.env.CLICKHOUSE_USER || "default";
export const CLICKHOUSE_PASSWORD = process.env.CLICKHOUSE_PASSWORD || "";
export const CLICKHOUSE_DB = process.env.CLICKHOUSE_DB || "webyz_analytics";

export const REDIS_HOST = process.env.REDIS_HOST || "127.0.0.1";
export const REDIS_PORT = Number(process.env.REDIS_PORT || 6379);

export const MAXMIND_LICENSE_KEY = process.env.MAXMIND_LICENSE_KEY ?? "";

// Where the dashboard SPA lives. Used for OAuth redirects and checkout returns.
export const FRONTEND_URL = process.env.FRONTEND_URL ?? "http://localhost:3041";
// Public marketing site.
// The marketing site is optional (self-hosters normally run without it), so
// in production an unset value means "none": it drops out of the CORS
// allowlist and nothing links to it. Development keeps the local port.
export const MARKETING_URL = process.env.MARKETING_URL ?? (IS_PROD ? "" : "http://localhost:3040");
export const APP_URL = process.env.APP_URL ?? FRONTEND_URL;

export const CORS_ORIGINS = (
  process.env.CORS_ORIGINS ||
  // The static example pages (examples/tracker) live on 127.0.0.1:5500 in
  // development only; production allows exactly the configured front ends.
  [FRONTEND_URL, MARKETING_URL, IS_PROD ? "" : "http://127.0.0.1:5500"].join(",")
)
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

export const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID ?? "";
export const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET ?? "";
export const GOOGLE_REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI ?? "";
export const GOOGLE_OAUTH_ENABLED = Boolean(
  GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET && GOOGLE_REDIRECT_URI,
);

// Google Search Console. Reuses the login OAuth client; the callback is its
// own endpoint so connecting a site never collides with the sign-in flow.
// Defaults to the login redirect's origin + /api/v1/gsc/callback; both URIs
// must be registered in the Google Cloud OAuth client.
export const GSC_REDIRECT_URI =
  process.env.GSC_REDIRECT_URI ||
  (GOOGLE_REDIRECT_URI
    ? new URL("/api/v1/gsc/callback", GOOGLE_REDIRECT_URI).toString()
    : "");
export const GSC_ENABLED = Boolean(
  GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET && GSC_REDIRECT_URI,
);

// Google Analytics 4 import. The same login OAuth client again with its own
// callback (register it on the Google Cloud OAuth client too), plus the
// Google Analytics Admin and Data APIs enabled in that project.
export const GA4_IMPORT_REDIRECT_URI =
  process.env.GA4_IMPORT_REDIRECT_URI ||
  (GOOGLE_REDIRECT_URI
    ? new URL("/api/v1/imports/ga4/callback", GOOGLE_REDIRECT_URI).toString()
    : "");
export const GA4_IMPORT_ENABLED = Boolean(
  GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET && GA4_IMPORT_REDIRECT_URI,
);

/**
 * Where prepared "Export data" zips are kept until they expire. A volume in
 * the compose stacks (infra/docker-compose.yml `exports`), so a file survives
 * a redeploy within its seven days.
 */
export const EXPORTS_DIR = process.env.EXPORTS_DIR || path.join(process.cwd(), "exports");

/** 64 hex chars (32 bytes) for AES-256-GCM at rest; see core/gsc/token-crypto.ts. */
export const ENCRYPTION_KEY = (process.env.ENCRYPTION_KEY ?? "").trim();

/**
 * Drop events whose page hostname is not the site's domain (or a subdomain,
 * or localhost). Stops a leaked site id being used to pollute someone else's
 * numbers. "off" disables it for setups that serve one site from many hosts.
 */
export const INGEST_HOSTNAME_CHECK = (process.env.INGEST_HOSTNAME_CHECK ?? "on").trim().toLowerCase() !== "off";

/**
 * Drop events from known data-centre, hosting and VPN address ranges
 * (core/bots/datacenter-ips.ts). `off` disables it. The ranges come from the
 * comma-separated URLs in DATACENTER_IP_LISTS, fetched daily by the
 * `update-datacenter-ips` job into geo/datacenter-ips.txt; the default is the
 * MIT-licensed X4BNet list, rebuilt from provider ASNs by its maintainers,
 * plus Google Cloud's own published ranges, which that list only partly
 * covers. A JSON source is reduced to the CIDRs it quotes.
 */
export const BOT_DATACENTER_FILTER = (process.env.BOT_DATACENTER_FILTER ?? "on").trim().toLowerCase() !== "off";
export const DATACENTER_IP_LISTS = listEnv(process.env.DATACENTER_IP_LISTS, [
  "https://raw.githubusercontent.com/X4BNet/lists_vpn/main/output/datacenter/ipv4.txt",
  "https://raw.githubusercontent.com/X4BNet/lists_vpn/main/output/datacenter/ipv6.txt",
  "https://www.gstatic.com/ipranges/cloud.json",
]);

/**
 * Ranges never dropped even when a deny list carries them. Default: Apple's
 * published iCloud Private Relay egress ranges, which sit inside Akamai and
 * Cloudflare hosting space and belong to ordinary iPhone users.
 */
export const DATACENTER_IP_ALLOWLISTS = listEnv(process.env.DATACENTER_IP_ALLOWLISTS, [
  "https://mask-api.icloud.com/egress-ip-ranges.csv",
]);

/**
 * Referrer spam domains (core/bots/referrer-spam.ts); a request whose
 * referrer is one of them, or a subdomain, is dropped. Default: the Matomo
 * community list, the same one Plausible and Matomo use. `off` disables it;
 * empty means the default (config/list-env.ts).
 */
export const REFERRER_SPAM_LISTS = listEnv(process.env.REFERRER_SPAM_LISTS, [
  "https://raw.githubusercontent.com/matomo-org/referrer-spam-list/master/spammers.txt",
]);

/**
 * Exchange rate sources for revenue (core/revenue/rates-updater.ts), fetched
 * daily, earlier entries preferred. Default: the European Central Bank's
 * reference rates, which need no key. `off` freezes the table built into the
 * release; empty means the default (config/list-env.ts).
 */
export const EXCHANGE_RATE_URLS = listEnv(process.env.EXCHANGE_RATE_URLS, [
  "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml",
]);

/**
 * Behavioural filter (core/bots/clusters.ts): flag and drop groups of
 * traffic that behave like a browser farm. `off` disables both the detection
 * job and the ingest check.
 */
export const BOT_CLUSTER_FILTER = (process.env.BOT_CLUSTER_FILTER ?? "on").trim().toLowerCase() !== "off";

// ─── Billing (Paddle) ─────────────────────────────────────────────────────────
// Paddle is the merchant of record, which is why it is the provider: it sells,
// charges tax and pays out, so no card ever reaches this server.
export const PADDLE_API_KEY = (process.env.PADDLE_API_KEY ?? "").trim();
/** Secret of the notification destination, used to verify every webhook. */
export const PADDLE_WEBHOOK_SECRET = (process.env.PADDLE_WEBHOOK_SECRET ?? "").trim();
/**
 * Public client token. It can only open a checkout, so it is served to the
 * dashboard by the API rather than baked into the bundle: one prebuilt image
 * then works for any installation.
 */
export const PADDLE_CLIENT_TOKEN = (process.env.PADDLE_CLIENT_TOKEN ?? "").trim();
/**
 * Which Paddle to talk to. Defaults from the key itself (sandbox keys carry
 * "sdbx"), because pointing a sandbox key at production is a silent failure.
 */
export const PADDLE_ENVIRONMENT: "sandbox" | "production" =
  (process.env.PADDLE_ENVIRONMENT ?? "").trim().toLowerCase() === "production"
    ? "production"
    : (process.env.PADDLE_ENVIRONMENT ?? "").trim().toLowerCase() === "sandbox"
      ? "sandbox"
      : PADDLE_API_KEY.includes("sdbx")
        ? "sandbox"
        : "production";
/**
 * Refuse webhook deliveries from addresses that are not Paddle's, as listed by
 * Paddle itself (GET /ips, refreshed hourly). On in production, off in
 * development, because a dev tunnel delivers from its own address. Behind a
 * reverse proxy this needs TRUST_PROXY to be right, or every delivery looks
 * like it came from the proxy and is refused.
 */
export const PADDLE_IP_ALLOWLIST =
  (process.env.PADDLE_IP_ALLOWLIST ?? (IS_PROD ? "on" : "off")).trim().toLowerCase() === "on";
/**
 * Billing needs both halves: the API key to manage subscriptions and the
 * client token to open checkout. With either missing no plan is purchasable,
 * which is what GET /plans reports and both front ends render.
 */
export const BILLING_ENABLED = Boolean(PADDLE_API_KEY && PADDLE_CLIENT_TOKEN);
/**
 * `FREE_PLAN=off` retires the free plan: an account whose trial or paid plan
 * has ended has no plan at all, so collection stops, the dashboard is
 * read-only for a while, then locked, and its sites are finally deleted
 * (core/billing/no-plan). Off by default, deliberately not derived from
 * BILLING_ENABLED: it deletes customer data on a schedule, so an operator
 * turns it on by name, and a self-hosted install without a payment provider
 * keeps the free plan it has always had.
 */
export const FREE_PLAN_RETIRED = (process.env.FREE_PLAN ?? "on").trim().toLowerCase() === "off";
/**
 * The instant the free plan was retired on this server, required with
 * `FREE_PLAN=off` (ISO 8601, e.g. 2026-12-20T09:00:00Z). A free row created
 * before it belongs to an account that was promised the free plan: it gets
 * notice and a fresh trial. A free row created after it is an account without
 * a plan. It is set by the operator at the moment the switch is turned off,
 * not shipped in code: a date baked into a release would be in the past for
 * anyone who turns the switch off later, and every account that landed on
 * Free in between would lose it with no notice. Refused at boot when missing,
 * unreadable or in the future, because each of those would misfile accounts.
 */
export const FREE_PLAN_RETIRED_AT: Date | null = (() => {
  const raw = (process.env.FREE_PLAN_RETIRED_AT ?? "").trim();
  if (!FREE_PLAN_RETIRED) return null;
  const at = raw ? new Date(raw) : null;
  if (!at || Number.isNaN(at.getTime())) {
    throw new Error("FREE_PLAN=off needs FREE_PLAN_RETIRED_AT, the ISO 8601 instant the free plan was retired (see docs/configuration.md)");
  }
  if (at.getTime() > Date.now()) {
    throw new Error("FREE_PLAN_RETIRED_AT is in the future; set it to the moment FREE_PLAN is turned off, not a planned date");
  }
  return at;
})();

// ─── Email ────────────────────────────────────────────────────────────────────
// With no provider configured the console transport is used, which logs the
// message. That keeps signup and password reset usable in development.
export const EMAIL_FROM = process.env.EMAIL_FROM ?? "Webyz <onboarding@resend.dev>";
export const RESEND_API_KEY = process.env.RESEND_API_KEY ?? "";
export const SMTP_URL = process.env.SMTP_URL ?? "";

/**
 * Whether a password signup must confirm its address before it can sign in
 * and before its trial starts. "required" and "off" are explicit; "auto", the
 * default, requires it exactly when a mail provider is configured, so a
 * self-host without RESEND_API_KEY is not locked behind a link nobody can
 * receive while the hosted product, which sends mail, always verifies.
 */
export const EMAIL_VERIFICATION = (process.env.EMAIL_VERIFICATION ?? "auto").trim().toLowerCase();
export const EMAIL_VERIFICATION_REQUIRED =
  EMAIL_VERIFICATION === "required" || (EMAIL_VERIFICATION === "auto" && Boolean(RESEND_API_KEY));
/** How long a confirmation link stays valid. */
export const EMAIL_VERIFICATION_TTL_HOURS = Number(process.env.EMAIL_VERIFICATION_TTL_HOURS ?? 24);

/** How long a password reset link stays valid. */
export const PASSWORD_RESET_TTL_MINUTES = Number(
  process.env.PASSWORD_RESET_TTL_MINUTES ?? 30,
);

/**
 * Uptime monitoring (core/uptime). Checks run from this one server, so a
 * network problem here would read as every monitored site being down. When a
 * check fails the scheduler first asks these well-known hosts; if none of
 * them answers either, the fault is ours and the tick records nothing and
 * alerts nobody. `off` disables the cross-check.
 */
export const UPTIME_CANARY_URLS = listEnv(process.env.UPTIME_CANARY_URLS, [
  "https://www.cloudflare.com/",
  "https://www.google.com/generate_204",
]);
/** `off` stops the uptime scheduler; monitors stay as they are. */
export const UPTIME_CHECKS = (process.env.UPTIME_CHECKS ?? "on").trim().toLowerCase() !== "off";

/**
 * The live demo (core/demo): `on` creates one public site with generated
 * traffic, served at the dashboard's /demo, and keeps it current. For the
 * hosted product, which links to it from the marketing site; off by default,
 * so a self-hosted install has no site it did not create.
 */
export const DEMO_SITE = (process.env.DEMO_SITE ?? "off").trim().toLowerCase() === "on";
