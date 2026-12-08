# Configuration

Every setting is an environment variable. The API reads `apps/api/.env` in development (through `dotenv`) and the process environment in production; the compose stack builds the API's environment from `infra/.env`. The two front ends inline their `VITE_*` and `NEXT_PUBLIC_*` values at build time, so changing them means rebuilding.

## API (`apps/api`)

### Required

| Variable | Notes |
| --- | --- |
| `DATABASE_URL` | Postgres connection string, e.g. `postgresql://webyz:password@postgres:5432/webyz` |
| `CLICKHOUSE_URL` | e.g. `http://clickhouse:8123`. `CLICKHOUSE_HOST` is accepted as a legacy alias |
| `TRUST_PROXY` | **Required in production**, defaults to `false` in development. Which upstream hops may set the client address: a hop count such as `1` for one reverse proxy, a comma list of addresses or CIDRs (`10.0.0.0/8`, `loopback`), or `false` when clients connect directly. Never `true`. The rate limiter, session records, geo lookup and the visitor hash all depend on it |
| `EMAIL_VERIFICATION` | `auto` (default) requires password signups to confirm their address by email when `RESEND_API_KEY` is set and skips it otherwise; `required` and `off` force either. Unverified accounts sit on Free and cannot sign in; the trial starts when the link is opened. Google signups are verified on creation. `EMAIL_VERIFICATION_TTL_HOURS` (24) is the link's lifetime |
| `REGISTRATION` | `open` lets anyone create an account (the hosted product). Any other value, `disabled` by convention, allows only the first account and closes signups after it; the login page hides the signup link. The self-host stack defaults to `disabled` |
| `FRONTEND_URL` | Public origin of the dashboard, e.g. `https://app.example.com`. Used for CORS, OAuth redirects, share links and links in email |

### Databases and cache

| Variable | Default | Notes |
| --- | --- | --- |
| `CLICKHOUSE_USER` | `default` | |
| `CLICKHOUSE_PASSWORD` | empty | |
| `CLICKHOUSE_DB` | `webyz_analytics` | |
| `REDIS_HOST` | `127.0.0.1` | |
| `REDIS_PORT` | `6379` | |

### Server

| Variable | Default | Notes |
| --- | --- | --- |
| `PORT` | `3042` | |
| `NODE_ENV` | `development` | `production` switches on JSON logs, secure cookies, HSTS, and the required-variable checks |
| `LOG_LEVEL` | `info` | pino level |
| `APP_URL` | `FRONTEND_URL` | Where email links point; only set if it differs |
| `MARKETING_URL` | empty in production | Origin of the hosted service's marketing site, added to the CORS allowlist when set. Self-hosted installs leave it unset |
| `CORS_ORIGINS` | `FRONTEND_URL,MARKETING_URL` | Extra dashboard origins, comma separated. Ingest accepts any origin regardless |

### Ingest

| Variable | Default | Notes |
| --- | --- | --- |
| `INGEST_HOSTNAME_CHECK` | `on` | Drops events whose page hostname is not the site's domain, a subdomain of it, or localhost, so a site id copied from a snippet cannot be used to pollute that site's numbers. `off` disables it for a site served from many unrelated domains |
| `BOT_DATACENTER_FILTER` | `on` | Drops events whose client address is in a known data-centre, hosting or VPN range. Headless browsers on rented servers send a real browser's user agent and run the script, so the address is the one thing they cannot fake. The trade-off is that visitors on a commercial VPN are dropped too; `off` disables the check |
| `DATACENTER_IP_LISTS` | the X4BNet data-centre lists plus Google Cloud's published ranges | Comma-separated URLs of range lists: plain text with one address or CIDR per line (IPv4 and IPv6, `#` comments), or a JSON file such as a cloud provider's published ranges, from which every quoted CIDR is taken. The daily `update-bot-lists` job (first run one minute after start) downloads them into `apps/api/geo/datacenter-ips.txt`; a download that parses to under 1,000 ranges is rejected and the previous file stays. Run `npx tsx scripts/update-bot-lists.ts` to fetch at once. The API image carries a copy taken at build time (`lists-seed/`), used until the first download, so a fresh install filters from its first request |
| `DATACENTER_IP_ALLOWLISTS` | Apple's iCloud Private Relay egress list | Same format; addresses in these ranges are never dropped. Private Relay sends ordinary iPhone Safari users out through Akamai and Cloudflare space that the deny lists cover, so without this carve-out a third of its blocks would be treated as bots. Fetched by the same job into `apps/api/geo/datacenter-ips-allow.txt`. Add a corporate egress range here if an office behind a cloud proxy is being filtered |
| `REFERRER_SPAM_LISTS` | the Matomo referrer spam list | Domains whose fabricated referrals exist only to appear in your Sources card. A request whose referrer is one of them, or a subdomain, is dropped. Same job, `apps/api/geo/referrer-spam.txt`; `off` disables it. For every list variable an empty value means the default, because the compose files pass unset variables through as empty strings |
| `EXCHANGE_RATE_URLS` | the European Central Bank's daily reference rates | Where revenue's exchange rates come from (see Revenue in the tracker guide). Comma-separated URLs, earlier ones preferred; a currency takes its rate from the first source that has it. Understood: the ECB's XML, or JSON shaped `{ "base": "USD", "rates": { "EUR": 0.92, ... } }` as Open Exchange Rates, exchangerate-api and Frankfurter serve it (put any key in the URL). The daily `update-exchange-rates` job writes `apps/api/geo/exchange-rates.json`; a download with fewer than 20 currencies is rejected and the previous table stays. The ECB covers about thirty currencies and no Gulf currency, so add a wider source if you sell in AED or SAR. `off` freezes the table built into the release |
| `BOT_CLUSTER_FILTER` | `on` | Behavioural filter. Every five minutes the `detect-scripted-traffic` job looks at the last hour of sessions per site, grouped by screen size, browser and language, and flags a group of at least 50 visits from at least 20 visitors when 95% or more are single-pageview visits and not one reported engagement (people switch tabs and scroll; scripts do not). Requests matching a flagged group are dropped for 24 hours. A site is only examined once at least 30 of its sessions in that hour carry engagement, which proves its tracker is current, so a site still on an older cached tracker is never judged. `off` disables detection and the check |

### Uptime monitoring

| Variable | Default | Notes |
| --- | --- | --- |
| `UPTIME_CHECKS` | `on` | The `uptime-checks` job runs every minute in the API process and requests the monitors that are due ([guide](uptime.md)). `off` stops it; monitors and their history stay as they are. |
| `DEMO_SITE` | `off` | `on` creates a public demo site with generated traffic ("Larkspur", `larkspur.example`) and serves it signed out at the dashboard's `/demo`; the `demo-traffic` job writes its traffic every minute, starting with 180 days of history. For an operator who wants a public demo to link to. The site belongs to an internal account nobody can sign in to, takes no real events, and stays until you delete that account's site by hand after turning the setting off. |
| `FREE_PLAN` | `on` | `on` keeps the Free plan: an account whose trial or paid plan ends drops to it. `off` retires it, for an operator who sells plans: such an account then has no plan, so collection stops, its dashboards stay readable for 30 days, and its sites and their analytics are deleted after 60 days, with an email before each step ([self-hosting](self-hosting.md#plans-on-a-self-hosted-install)). It deletes data on a schedule, so it is never switched on by anything else, it does nothing at all without a working mail provider (`RESEND_API_KEY`), and it needs `FREE_PLAN_RETIRED_AT`. Leave it `on` unless you run a paid service. |
| `FREE_PLAN_RETIRED_AT` | unset | Required with `FREE_PLAN=off`: the ISO 8601 instant the switch was turned off, for example `2026-12-20T09:00:00Z`. Accounts on Free before it are emailed and moved to a fresh trial; accounts that lose a plan after it have no plan. The server refuses to start when it is missing, unreadable or in the future. Never change it once set. |
| `UPTIME_CANARY_URLS` | `https://www.cloudflare.com/`, `https://www.google.com/generate_204` | Checks run from this one server, so when a check fails the job first requests these hosts. If none answers, the fault is this server's network: the round's failures are discarded and nobody is emailed. Comma-separated; `off` skips the cross-check. The requests carry no customer data. |

### Email

| Variable | Default | Notes |
| --- | --- | --- |
| `RESEND_API_KEY` | empty | When set, email is sent through Resend. When empty, no mail is sent: in development each message is printed to the log so reset and confirmation links are usable locally, in production only a warning naming the subject and recipient is logged. Set it before real users arrive |
| `EMAIL_FROM` | `Webyz <onboarding@resend.dev>` | Sender for all mail; use an address on a domain verified in Resend |
| `PASSWORD_RESET_TTL_MINUTES` | `30` | How long a reset link stays valid |

There is no SMTP transport. `SMTP_URL` is read but unused; contributions welcome.

### Google

| Variable | Notes |
| --- | --- |
| `ENCRYPTION_KEY` | 64 hex characters (`openssl rand -hex 32`). Encrypts the Search Console and Google Analytics import refresh tokens and the payment provider keys connected for revenue, at rest with AES-256-GCM. Required in production when Search Console is enabled, and before a payment provider can be connected (the connect request answers 503 `REVENUE_ENCRYPTION_KEY_MISSING` without it); `setup.sh` generates it. Changing it makes existing connections unreadable until sites reconnect |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | OAuth client for Google sign-in, Search Console and Google Analytics import. Both empty means all three are off and the login page shows no Google button |
| `GOOGLE_REDIRECT_URI` | `https://api.example.com/api/v1/users/auth/google/callback`; register it in the Google Cloud console |
| `GSC_REDIRECT_URI` | Defaults to the login redirect's origin plus `/api/v1/gsc/callback`; register it too and enable the Search Console API on the project |
| `GA4_IMPORT_REDIRECT_URI` | Google Analytics import. Defaults to the login redirect's origin plus `/api/v1/imports/ga4/callback`; register it on the same OAuth client and enable the **Google Analytics Admin API** and **Google Analytics Data API** on the project. The import asks for the `analytics.readonly` scope, which Google classes as sensitive: until the OAuth consent screen is verified, only accounts listed as test users can connect |

### Exports

| Variable | Notes |
| --- | --- |
| `EXPORTS_DIR` | Where prepared **Export data** zips are kept until they expire, seven days after they are ready. Defaults to `exports` in the API's working directory, which the compose stack mounts as the `exports` volume so a file survives a redeploy |

### Billing

| Variable | Notes |
| --- | --- |
| `PADDLE_API_KEY` | Paddle Billing API key (`pdl_live_apikey_...` or `pdl_sdbx_apikey_...`). Manages subscriptions, charges and transactions |
| `PADDLE_CLIENT_TOKEN` | Paddle client-side token (`live_...` or `test_...`). Public by design: the API serves it to the dashboard so checkout can open. Paid plans are purchasable only when this and the API key are both set |
| `PADDLE_WEBHOOK_SECRET` | The notification destination's secret key (`pdl_ntfset_...`). Every webhook is rejected unless its signature matches |
| `PADDLE_ENVIRONMENT` | `sandbox` or `production`. Defaults from the API key, which carries `sdbx` for sandbox keys |
| `PADDLE_IP_ALLOWLIST` | `on` refuses webhook deliveries from addresses Paddle does not publish at `GET /ips` (fetched, cached an hour, never hard-coded). Default `on` in production, `off` elsewhere because a development tunnel delivers from its own address. Needs `TRUST_PROXY` to be right behind a proxy |

Point the Paddle notification destination at `https://<api-host>/api/v1/paddle/webhook`. Read `apps/api/docs/billing-runbook.md` before going live; the payment-recovery setting there is not optional.

Self-hosters normally leave Paddle empty. See [self-hosting.md](self-hosting.md) for what that means for plans.

### Geo

| Variable | Notes |
| --- | --- |
| `MAXMIND_LICENSE_KEY` | Free GeoLite2 key. The weekly `update-geo` job (first run five minutes after start) downloads `GeoLite2-City.mmdb` into `apps/api/geo/` (a volume in Docker, shared with the data-centre range list above). Without it, country, region and city stay empty |

## Dashboard (`apps/app`)

Nothing is required. A self-hosted install serves the dashboard and the API from one domain, so the dashboard uses its own origin for the API at runtime, which is what lets the prebuilt image work for any domain. In `pnpm dev` both variables default to the local ports.

| Variable | Notes |
| --- | --- |
| `VITE_API_BASE_URL` | Optional. Set at build time only when the API is on a different origin than the dashboard (the hosted product runs `app.` and `api.` subdomains). Every API call, the Google login link and the install snippet are built from it; when unset, from `window.location.origin` |
| `VITE_MARKETING_URL` | Optional, unset on self-hosted installs. Origin of the hosted service's marketing site, for the Home link and the terms and privacy links on login and signup; empty hides them |

## Marketing site (`apps/web`)

Not part of a self-hosted install. `apps/web` is the hosted service's public landing, pricing, documentation and legal pages; it is listed here because it lives in this repository.

| Variable | Default | Notes |
| --- | --- | --- |
| `NEXT_PUBLIC_APP_URL` | `http://localhost:3041` | Where "Log in" and "Start free" go |
| `NEXT_PUBLIC_API_BASE_URL` | `http://localhost:3042` | The pricing page fetches `/api/v1/plans` from here, on the server, so this must be reachable from the web container |
| `NEXT_PUBLIC_GITHUB_URL` | the upstream repository | The "View on GitHub" link |
| `NEXT_PUBLIC_SITE_URL` | `http://localhost:3040` | The site's own public origin, for canonical URLs, Open Graph tags and the sitemap |

The localhost defaults exist for `pnpm dev`. `apps/web/Dockerfile` requires `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL` and `NEXT_PUBLIC_API_BASE_URL` as absolute origins and fails the build otherwise, because the values are inlined at build time and a missing one would publish localhost links.

Company facts for the privacy and terms pages are code, not environment: `apps/web/src/lib/legal.ts`.

## Compose stack (`infra/.env`)

`infra/setup.sh` writes this file. The compose files derive the API's environment from it so passwords and the hostname are written once:

| Variable | Notes |
| --- | --- |
| `DOMAIN` | The public hostname, e.g. `analytics.example.com`. Caddy issues its certificate |
| `BASE_URL` | `https://` plus `DOMAIN`. Becomes the API's `FRONTEND_URL` and `APP_URL` and the Google redirect base |
| `POSTGRES_PASSWORD`, `CLICKHOUSE_PASSWORD` | Generated by `setup.sh`; used only inside the stack |
| `TRUST_PROXY` | `1` for the bundled Caddy or one proxy of your own |
| `IMAGE_REGISTRY`, `IMAGE_TAG` | Where prebuilt images come from (`ghcr.io/webyz-org`) and which tag (`latest` or a version) |
| `API_BIND`, `API_PORT`, `APP_BIND`, `APP_PORT` | Only with `docker-compose.expose.yml`: where to publish the services for an external proxy; default `127.0.0.1`, `3042` and `3041` |
| Integration keys | `RESEND_API_KEY`, `EMAIL_FROM`, `MAXMIND_LICENSE_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `PADDLE_API_KEY`, `PADDLE_CLIENT_TOKEN`, `PADDLE_WEBHOOK_SECRET`, `PADDLE_ENVIRONMENT`, `PADDLE_IP_ALLOWLIST`, `CORS_ORIGINS`, `LOG_LEVEL`, passed through to the API |
