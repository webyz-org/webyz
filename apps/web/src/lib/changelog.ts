/**
 * The public release notes rendered at /changelog.
 *
 * Two changelogs exist on purpose, and they are not the same document.
 * CHANGELOG.md in the repository root is the operator's file: Keep a
 * Changelog, exhaustive, written for someone about to upgrade a self-hosted
 * install and scan the Breaking subsection. This file is the reader's file:
 * dated entries in plain language for people using the hosted product. It is
 * written by hand rather than parsed from that one because that file carries
 * no dates and, until the first release tag, a single "Unreleased" section.
 *
 * Shipping a release: add an entry at the top of RELEASES and the matching
 * section to CHANGELOG.md. Entries are rendered in the order written here and
 * are never sorted, so newest goes first. A slug is a permalink the moment the
 * page is deployed; change the title freely, never the slug.
 */

/** New capability, a change to something that existed, or a bug put right. */
export type ChangeKind = "new" | "improved" | "fixed";

export type ChangeItem = { kind: ChangeKind; text: string };

export type Release = {
  /** URL fragment, so one entry is linkable. Stable once published. */
  slug: string;
  /** ISO, YYYY-MM-DD. */
  date: string;
  title: string;
  /** A sentence or two under the title. Optional. */
  summary?: string;
  /** Short label beside the date, such as "Beta". Optional. */
  tag?: string;
  items: ChangeItem[];
};

export const KIND_LABEL: Record<ChangeKind, string> = {
  new: "New",
  improved: "Improved",
  fixed: "Fixed",
};

/** Reading order inside an entry: what you gained, what changed, what was broken. */
const KIND_ORDER: ChangeKind[] = ["new", "improved", "fixed"];

export const sortItems = (items: readonly ChangeItem[]): ChangeItem[] =>
  [...items].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));

export const RELEASES: Release[] = [
  {
    slug: "revenue",
    date: "2026-12-08",
    title: "Revenue, next to the traffic that earned it",
    summary: "Add an amount to any event and see what each source, campaign and country brought in.",
    items: [
      {
        kind: "new",
        text: 'Revenue tracking. Send an amount with any custom event, for example webyz.event("Purchase", { revenue: 49.99, currency: "USD", order_id: "A-1001" }), and the overview gains a Revenue tile and graph with orders, average order and revenue per visitor. Goals and custom events show what they earned, and the expanded source, campaign, country and device tables show revenue per row.',
      },
      {
        kind: "new",
        text: "One reporting currency per site. Payments in other currencies are converted at the day's rate, and the amount you sent is kept. Refunds are negative amounts, and an order id means a reloaded confirmation page is counted once.",
      },
      {
        kind: "new",
        text: "Connect Stripe or Paddle with a read-only key and every payment, renewal and refund is counted, including the ones whose confirmation page never loaded. Pass the visit's id from webyz.sessionId() into your checkout and the payment is credited to the source that brought the visitor, and so is every renewal after it. Selling with a free trial? Save the id at signup and pass it when the customer pays. The rest are shown as unattributed, never guessed.",
      },
      {
        kind: "new",
        text: "Revenue stays off shared dashboards unless you turn it on, and it is included in CSV exports.",
      },
    ],
  },
  {
    slug: "live-demo",
    date: "2026-12-07",
    title: "A live demo you can click through",
    summary: "See the dashboard working before you sign up, on a made-up site with generated traffic.",
    items: [
      {
        kind: "new",
        text: "A live demo of the real dashboard, no account needed. Open it from the top of this site and click through the overview, pages, outbound links, journeys, goals and funnels. The site in it is fictional and its visitors are generated; everything else is what you get.",
      },
    ],
  },
  {
    slug: "plans-and-founder",
    date: "2026-12-06",
    title: "Every feature on every plan, a one-payment plan, and no more free plan",
    summary:
      "Plans now differ only in size, there is a plan you pay for once, and the hosted free plan is retired. Nobody loses data without notice.",
    items: [
      {
        kind: "improved",
        text: "Every paid plan has every feature. Starter gains user journeys and API access; you now choose a plan by traffic, websites and people, not by which reports you can open. Prices are unchanged.",
      },
      {
        kind: "improved",
        text: "Higher limits at the same price. Starter: 10 websites, 3 team seats, 2 years of history, 10 uptime monitors. Growth: 30 websites, 10 seats, 3 years, 30 monitors. Business: unlimited websites and seats, 5 years, 100 monitors. They apply to existing subscriptions at once.",
      },
      {
        kind: "new",
        text: "The Founder plan: one payment instead of a subscription, for as long as the hosted service runs. 500,000 events a month, 10 websites, 5 seats, 2 years of history, 20 monitors and every feature. It is limited to 100 seats, sold in four steps from $59 to $129, with a full refund within 30 days. The pricing page shows the real seat count.",
      },
      {
        kind: "improved",
        text: "The free plan on the hosted service is retired. New accounts still start with a 30 day trial of everything, with no card. When a trial or a plan ends without a new one, collection stops, dashboards stay readable and exportable for 30 days, and data is deleted after 60 days, with an email before each step.",
      },
      {
        kind: "improved",
        text: "If you are on the free plan today, nothing is taken away overnight: you get an email and a fresh 30 day trial of every feature, starting then. Self-hosted installs keep the free plan and are not affected.",
      },
    ],
  },
  {
    slug: "uptime-monitoring",
    date: "2026-12-05",
    title: "Uptime monitoring",
    summary:
      "Webyz can now watch the pages that matter and email you when one stops answering. It sits beside your analytics, on every plan, with nothing to install.",
    items: [
      {
        kind: "new",
        text: "Uptime monitors. Open a site, choose Uptime and add a URL: the home page, the checkout, an API health endpoint. Webyz requests it on a schedule, from every minute to once a day, and emails you when it goes down and again when it recovers, with how long it was down. An expired certificate counts as down.",
      },
      {
        kind: "new",
        text: "One failed check is not an outage. A failure is checked again a minute later, and only repeated failures open an incident, so a dropped connection does not wake you up. You get two emails per outage and nothing in between.",
      },
      {
        kind: "new",
        text: "For each monitor: uptime over 24 hours, 7, 30 or 90 days, average and 95th percentile response time with a chart, one bar per day for the last 90 days, and every incident with its start, its duration and what the check saw. You can also mark a response as slow above a threshold of your choosing.",
      },
      {
        kind: "new",
        text: "Monitors are included on every plan and never count as events: 1 on Free checked every 5 minutes at the fastest, and 5, 20 and 50 on Starter, Growth and Business, checked as often as every minute. Checks run from one location for now, which the uptime guide in the docs explains honestly.",
      },
      {
        kind: "fixed",
        text: "Background jobs that run every minute sometimes skipped a minute, so resuming an interrupted import or tidying an expired export could take a minute longer than it should.",
      },
    ],
  },
  {
    slug: "privacy-and-pages-fixes",
    date: "2026-11-19",
    title: "Two fixes: a privacy correction and a blank row",
    summary:
      "One of these is a mistake of ours that the privacy policy said could not happen, so it is written up here rather than fixed quietly.",
    items: [
      {
        kind: "fixed",
        text: "The country lookup kept visitor IP addresses in a server-side cache for up to 30 days. Our privacy policy says an address is used in memory and discarded, and that was not true of this cache. It was never written to the analytics database or shown anywhere. The cache was removed on 12 November and the addresses already in it were deleted; a lookup now lives only in the server's memory.",
      },
      {
        kind: "fixed",
        text: "A visit to a broken link ending in /undefined showed as a blank row in Pages, Entry pages and Exit pages. It now shows as /undefined, so you can find the link that causes it, and older visits are labelled (none).",
      },
    ],
  },
  {
    slug: "more-events-on-every-plan",
    date: "2026-10-29",
    title: "More events on every plan",
    summary:
      "Every plan now includes more events a month, at the same price. Overage pricing has not changed.",
    items: [
      {
        kind: "improved",
        text: "Free includes 20,000 events a month, up from 10,000. A site paused under the old limit resumes within the hour.",
      },
      {
        kind: "improved",
        text: "Starter includes 250,000 events (was 100,000), Growth 1,000,000 (was 500,000) and Business 5,000,000 (was 2,000,000). The current billing period counts against the new allowance.",
      },
    ],
  },
  {
    slug: "import-your-history",
    date: "2026-10-29",
    title: "Bring your history with you",
    summary:
      "Switching tools used to mean starting from an empty dashboard. Now your Google Analytics 4 or Plausible history comes with you.",
    items: [
      {
        kind: "new",
        text: "Import from Google Analytics 4: connect your Google account in the site's settings, pick the property, and Webyz copies its daily history across. Access is read-only and revoked the moment the import finishes.",
      },
      {
        kind: "new",
        text: "Import from CSV: drop in a Plausible export as it is, or any tool's data written in the same CSV format, which the docs describe file by file. Exit pages, regions, cities, outbound links and downloads all come across, labelled the way Webyz labels its own data. A site can hold up to five imports, Google Analytics and CSV mixed, as long as their dates do not overlap.",
      },
      {
        kind: "new",
        text: "Imported days are added to the overview, the graph, every breakdown, goals, custom events, outbound links and CSV exports, for the dates before Webyz began tracking, so nothing is counted twice. Visits from AI assistants are grouped as their own channel in imported data too.",
      },
      {
        kind: "new",
        text: "Export data: download your site's tracked history, as far back as your plan keeps it, as one zip of CSVs, in the same format the import reads and Plausible uses, so your data goes wherever you take it. Choose Export to CSV, and we email you when the file is ready. It stays downloadable for seven days and is then deleted, or delete it yourself sooner.",
      },
      {
        kind: "new",
        text: "Filters work on imported data the way they do in Plausible: when the filter and the report come from the same imported report (a country and its regions, a source and its campaigns), your history stays in the numbers. Only a filter that crosses two reports, like a country on the browsers list, leaves it out, and the dashboard says so.",
      },
      {
        kind: "new",
        text: "The Pages report shows scroll depth and time on page for every page, sortable, and on each page's detail. Imported history is in the Pages report too, Plausible's scroll depth and time on page included.",
      },
      {
        kind: "new",
        text: "Three new tabs on the Contents card: page titles, hostnames, and the terms visitors search your site for, read from your search page's URL with nothing to install.",
      },
      {
        kind: "improved",
        text: "Browser and operating system versions read as major.minor (Chrome 128.0, macOS 14.4), so the same version is one row whether it was tracked or imported. Links and segments that filter on a longer version still work.",
      },
      {
        kind: "fixed",
        text: "Visits through Facebook's and Instagram's link redirects (lm.facebook.com, l.instagram.com) and from image search on Google were counted as Referral. They now count as Organic Social and Organic Search.",
      },
      {
        kind: "fixed",
        text: "The weekly and monthly graphs showed zero for periods that did not start on a Sunday or on the 1st. They now show every week and month.",
      },
    ],
  },
  {
    slug: "ai-assistants-channel",
    date: "2026-09-29",
    title: "Traffic from AI assistants",
    summary:
      "Visits from ChatGPT, Perplexity, Claude, Gemini and other assistants used to hide inside Referral. They now have a channel of their own.",
    items: [
      {
        kind: "new",
        text: "An AI Assistants channel in the Channels tab. A visit counts when it arrives from an assistant's site, or from a link the assistant tagged itself (ChatGPT adds utm_source=chatgpt.com, which also catches clicks from its apps, where no referrer is sent). A paid campaign tag still wins over the assistant.",
      },
      {
        kind: "new",
        text: "It covers your history too: visits recorded before today are regrouped when the dashboard reads them, so you can compare this month's AI traffic with last quarter's straight away. Click the row to filter the whole dashboard to those visits, open Sources to see which assistant sent them, or save it as a segment.",
      },
    ],
  },
  {
    slug: "outbound-links",
    date: "2026-09-25",
    title: "Where visitors leave to",
    summary:
      "The script could already count clicks on links to other sites. Now the dashboard has a place to read them.",
    items: [
      {
        kind: "new",
        text: "An Outbound links card on the dashboard: destinations grouped by domain, each opening into the exact links, and the pages the clicks came from. Every row shows visitors, clicks, and in the expanded view the click-through rate over all visitors, the same way a goal reads.",
      },
      {
        kind: "new",
        text: "Clicking a destination filters the whole dashboard to the sessions that clicked out to it, so which sources or pages send people to the app store is one click away. The two filters (outbound domain, outbound link) work in the filter form, in saved segments and on the API, and each grouping exports as CSV.",
      },
      {
        kind: "new",
        text: "An Outbound page in the site navigation: totals against the previous period, clicks over time, the full lists of destinations, links and pages, and, once you click a destination, who clicks out to it by source, country, device and browser. File downloads get a filter of their own and three CSV exports: files, file types, and the pages they were taken from.",
      },
      {
        kind: "improved",
        text: "The script stores an outbound destination without its fragment, can drop the query string, records the link's label so two links to one address can be told apart, and lets you list hosts to keep internal, including your own subdomains. A click never waits more than 300 ms for its beacon before the page moves on.",
      },
      {
        kind: "improved",
        text: "The install snippet has tick boxes for outbound links, file downloads and 404 pages that write the right attribute for you. Outbound links is ticked by default; the other two stay off, because each download or 404 is an event that counts towards your allowance.",
      },
      {
        kind: "improved",
        text: "Every page in a site's navigation now shows changes against the previous period in the same green and red as the Overview, in light and dark mode, and the site pages share one header and one style of summary card.",
      },
    ],
  },
  {
    slug: "blog-and-changelog",
    date: "2026-09-18",
    title: "A blog, and this page",
    summary:
      "Two pages on the marketing site: the release notes you are reading, and somewhere to write properly about how the numbers are made.",
    items: [
      {
        kind: "new",
        text: "This changelog, at /changelog, with an RSS feed. Releases land here first, told in plain language; the repository's CHANGELOG.md stays the exhaustive version an operator reads before upgrading a self-hosted install.",
      },
      {
        kind: "new",
        text: "A blog at /blog, also with a feed. Three pieces to open it: a comparison of seven Google Analytics alternatives with prices read from each vendor's own page, what the metrics that matter actually are, and how to measure traffic without identifying anyone.",
      },
    ],
  },
  {
    slug: "billing-counts-every-hour",
    date: "2026-09-17",
    title: "Billing counts every hour, and a trial can buy a plan",
    summary:
      "A pass over the money path. Both of these were found by reconciling what the usage ledger said against what the hourly buckets held.",
    items: [
      {
        kind: "fixed",
        text: "Usage now counts the partial hour a billing period starts in. A period is anchored to the moment the subscription began, so it almost never starts on the hour, and that first hour was discarded rather than counted: every period was short by up to an hour of traffic. Counts were low, never high, so no account was overcharged. Open periods correct themselves on the next hourly sync.",
      },
      {
        kind: "fixed",
        text: "A trial that used up its allowance can now buy a plan. It was a dead end: the billing page read an exhausted trial as an account that already pays, so the plan being trialled showed as current and could not be clicked, and every other plan opened a dialog that failed.",
      },
      {
        kind: "fixed",
        text: "Cancelling a subscription closes its usage period with a final count that includes the hour the cancellation lands in, so a closed period's total always matches its own hourly buckets. A period left open by an interrupted cancellation is swept up by the next hourly sync.",
      },
    ],
  },
  {
    slug: "site-favicons",
    date: "2026-09-15",
    title: "Every site wears its own favicon",
    items: [
      {
        kind: "new",
        text: "The website list and the site switcher show each site's real favicon, falling back to the coloured initial tile when a site has none.",
      },
      {
        kind: "improved",
        text: "The icon is fetched and cached by the Webyz API, never by your browser. Loading icons directly from a third-party service would hand it the full list of domains you are signed in to.",
      },
    ],
  },
  {
    slug: "bot-filtering-and-engagement",
    date: "2026-09-12",
    title: "Four bot filters, and engagement that counts",
    summary:
      "Scripted traffic was a third of the first live site's busiest hour. Four filters now sit in front of ingest, cheapest first, and every drop is counted so you can see what they caught.",
    items: [
      {
        kind: "new",
        text: "Engagement tracking: the script reports how long a page was visible and how far it was scrolled when the tab is hidden, loses focus or is left. Visit duration runs to the last report, so a single-page visit is no longer 0 s. Engagement reports are never billed as events.",
      },
      {
        kind: "new",
        text: "Filtered traffic on the overview: the total the filters refused for the period, with the split by reason on hover.",
      },
      {
        kind: "new",
        text: "Four ingest filters: a crawler and headless-browser database, known data-centre and VPN address ranges with Apple's iCloud Private Relay egress carved out, the Matomo referrer-spam list, and a behavioural filter that flags groups of identical single-page visits with no engagement from any of them.",
      },
      {
        kind: "improved",
        text: "Bounce rate and visit duration now match Plausible and Umami: a custom event counts as engagement, so it ends the bounce and extends the visit.",
      },
      {
        kind: "fixed",
        text: "The behavioural filter judges a group only on pageviews that carry a screen size and a language, so visits recorded before those were stored can no longer trip it.",
      },
    ],
  },
  {
    slug: "open-source",
    date: "2026-09-11",
    title: "Webyz is open source",
    summary:
      "The whole product is on GitHub under AGPL-3.0: the API, the dashboard, the tracker and the infrastructure that runs the hosted service. What you self-host is what we run.",
    items: [
      {
        kind: "new",
        text: "One-command self-hosting: infra/setup.sh, then docker compose up -d. Caddy and a Let's Encrypt certificate come with it, and prebuilt images are published for amd64 and arm64.",
      },
      {
        kind: "new",
        text: "Six documentation guides at /docs, rendered from the Markdown that sits next to the code it describes: self-hosting, configuration, the tracker, the HTTP API, development and architecture.",
      },
      {
        kind: "new",
        text: "Logos for the in-app and OEM browsers that were showing a placeholder, among them Facebook, Instagram, X, TikTok, WeChat, the Google app, Vivo, HeyTap, MIUI, Huawei, UC, Yandex, Vivaldi, DuckDuckGo and Ecosia, plus the operating systems that were missing one.",
      },
      {
        kind: "fixed",
        text: "A long page URL no longer overflows its row in the Pages card.",
      },
    ],
  },
  {
    slug: "hosted-beta",
    date: "2026-09-09",
    tag: "Beta",
    title: "The hosted beta opens",
    summary: "webyz.io is live. Sign up, add a site, paste one script tag before the closing body tag.",
    items: [
      {
        kind: "new",
        text: "The dashboard: traffic over time in your site's own timezone, sources, pages, entry and exit pages, devices, geography, realtime, goals and funnels, journeys, and drill-down filters on every card.",
      },
      {
        kind: "new",
        text: "A small tracker that sets no cookie and writes nothing to the browser. Visitors are identified by a server-side hash that rotates daily, and the IP address is used for the country lookup and then dropped.",
      },
      {
        kind: "new",
        text: "Every new account gets a 30 day trial of Growth and then the free plan. A trial ending never deletes anything.",
      },
      {
        kind: "new",
        text: "Shareable dashboards with an optional password, an embed mode for iframes, weekly and monthly email reports, traffic spike alerts, CSV export and read-only API keys.",
      },
    ],
  },
];

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/**
 * "17 September 2026". Formatted here rather than with Intl so the string is
 * the same whoever renders it: the page is prerendered on the server and the
 * feed is built from the same function.
 */
export const formatReleaseDate = (iso: string): string => {
  const [year, month, day] = iso.split("-").map(Number);
  return `${day} ${MONTHS[month - 1]} ${year}`;
};

/** RFC 822, which is what an RSS pubDate must be. Releases are dated, not timed. */
export const toRfc822 = (iso: string): string => new Date(`${iso}T09:00:00Z`).toUTCString();

export const LATEST_RELEASE_DATE = RELEASES[0]?.date ?? null;
