# The tracker

One script tag, served by your Webyz API. It records pageviews automatically, follows client-side navigation in single-page apps, and sends custom events when you ask it to.

```html
<script defer src="https://api.example.com/js/script.js"
  data-site-id="YOUR_SITE_ID"
  data-endpoint="https://api.example.com/api/v1/track"></script>
```

Both attributes are required. The site id is on the setup screen after you add a website and in Site settings. The script is about 7 KB gzipped, loads with `defer`, and never blocks rendering.

## Options

All configuration is `data-*` attributes on the script tag.

| Attribute | Default | Effect |
| --- | --- | --- |
| `data-site-id` | required | Which website the events belong to |
| `data-endpoint` | required | Where to send them, normally `<api>/api/v1/track` |
| `data-domain` | page hostname | Report a different hostname, e.g. one site served from several domains |
| `data-auto-track` | `true` | Set `false` to send nothing automatically and call the API yourself |
| `data-track-localhost` | `false` | Set `true` to record traffic from `localhost` while developing |
| `data-exclude-search` | `false` | Set `true` to drop the query string from recorded URLs |
| `data-exclude-hash` | `false` | Set `true` to drop the fragment from recorded URLs |
| `data-hash-routing` | `false` | Set `true` for apps that route on the fragment (`/#/about`): a `hashchange` counts as a pageview and the fragment stays in the path |
| `data-outbound-links` | `false` | Set `true` to send an `Outbound Link: Click` event, with the destination as the `href` property and the link's label as `text`, when a visitor clicks a link to another host |
| `data-outbound-ignore` | | Comma list of hosts not to count as outbound: `cdn.example.com,*.example.com` (a leading `*.` matches every subdomain, which is how the site's own subdomains stay internal) |
| `data-outbound-strip-query` | `false` | Set `true` to store outbound destinations without their query string. The fragment (`#...`) is never stored |
| `data-file-downloads` | `false` | Set `true` to send a `File Download` event (`href` property) for clicks on links to files; `data-file-types="pdf,zip"` replaces the default extension list |
| `data-track-404` | `false` | Set `true` to send a `404` event (`page` property) on pages that carry `<meta name="webyz-404">` |
| `data-respect-dnt` | `true` | Set `false` to record visitors who have Do Not Track on |
| `data-debug` | `false` | Set `true` to log what the script does to the console |

## What is sent

For each pageview or event: the page URL and title, the referrer, the browser language and screen size, a timestamp, and any custom properties you add. When a page is hidden, loses focus or is left, the script also sends an engagement report: how many milliseconds the page was actually visible since the last report and the deepest scroll position as a percentage. The server adds that time to the visit, so a one-page visit that was read for two minutes is a two minute visit rather than 0 s, and stores the report per page for time-on-page and scroll depth. Engagement reports are not events: they are not billed and do not appear as activity. Nothing identifies the visitor: no cookie, no local storage, no fingerprint. The server derives a visitor id from a hash of the site, IP address, user agent and a salt that rotates every day, so a person is one visitor within a day and cannot be followed across days. The IP is used for that hash and for a country lookup on the server, then discarded. Details in the [privacy policy](../apps/web/src/app/privacy/page.tsx) the hosted service publishes.

Requests go as a JSON `POST`. If the browser blocks that, the script falls back to a `GET` that returns a transparent pixel.

## Custom events

Two ways.

From JavaScript:

```js
webyz.event("Signup", { plan: "growth" });
```

From markup, on any element. A click sends the event named in `data-analytics-event`, with every other `data-analytics-*` attribute as a property:

```html
<button data-analytics-event="Signup" data-analytics-plan="growth">Start free</button>
```

For links the script delays navigation just long enough to get the event out, unless the link opens in a new tab or the click carries a modifier key.

Events appear on the dashboard's Conversions card as custom events; make one a goal to count conversions and use it in funnels. Clicking an event on the dashboard filters everything to sessions that fired it and opens a Properties tab that breaks the event down by any property you sent (`Signup` by `plan`, say). Property names and values are stored as free text. Do not put personal data in them. `url`, `path`, `title`, `name`, `ref`, `lang` and `screen` are reserved payload keys and cannot be property names.

## Revenue

Any custom event can carry money. Add three properties:

```js
webyz.event("Purchase", {
  revenue: 49.99,      // in the currency's main unit: 49.99, not 4999
  currency: "USD",     // ISO 4217; optional, defaults to the site's reporting currency
  order_id: "A-1001",  // optional, recommended: the same order is counted once
});
```

Or from markup:

```html
<button data-analytics-event="Purchase" data-analytics-revenue="49.99" data-analytics-currency="USD">Buy</button>
```

There is nothing to set up first: an event with a readable `revenue` is counted from the moment it arrives, whether or not a goal exists for it. Make the event a goal to see its revenue beside its conversion rate.

- **Where it shows.** A Revenue tile and graph metric on the overview, with orders, average order and revenue per visitor; a Revenue column on goals and custom events; and revenue per source, channel, campaign, country, device and every other visit breakdown in the expanded views and CSV exports. Revenue is credited to the visit it happened in, so a source's revenue is what its visits spent.
- **Currency.** Each site has one reporting currency (site settings, Goals). An event in another currency is converted when it arrives, at that day's rate, and the amount you sent is kept beside it. Rates come from the European Central Bank by default (about thirty currencies; see `EXCHANGE_RATE_URLS` in the configuration guide for more). An amount in a currency with no rate is stored but left out of totals, and the dashboard says how many payments that affects.
- **Refunds.** Send a negative amount: `webyz.event("Refund", { revenue: -49.99 })`. Revenue is net of refunds; orders and the average order count sales only.
- **Duplicates.** A confirmation page that is reloaded sends its event again. With an `order_id`, an order already seen for the site in the last 30 days is dropped whole, so neither the revenue nor the conversion is counted twice. Without one, every event counts.
- **Mistakes are visible.** If `revenue` is not a plain number (`"12abc"`, `"1e3"`, `"49,99"`), is zero, or `currency` is not a known code, the event is kept and `revenue`, `currency` and `order_id` stay ordinary properties, where the Properties tab shows what was sent. Nothing is guessed.
- **Shared dashboards** do not show revenue unless you turn that on in site settings.
- `revenue`, `currency` and `order_id` are therefore reserved on events that carry a readable amount. Do not put personal data in `order_id`.

Revenue sent this way is what your pages report: a visitor with an ad blocker, a payment that completes later (a bank transfer) or a subscription renewal that happens with no visit is not seen, so it reads lower than your payment provider. Connecting the provider closes that gap.

### Payment providers

Connect Stripe or Paddle in site settings (Goals, Payment providers) and Webyz reads the payments itself: every charge, renewal, refund and chargeback, whether or not a confirmation page loaded. You paste a read-only API key; nothing is installed at the provider and no webhook is set up.

- **Stripe:** a restricted key with Read access to Charges and Refunds, Payment Disputes, and Checkout Sessions.
- **Paddle:** an API key with Read access to Transactions and Adjustments.

**What an amount is.** For both providers, revenue is what the customer paid: after discounts, tax included, before the provider's fees. It matches Stripe's gross volume and Paddle's transaction totals, not your payout. Paddle is the merchant of record and keeps the tax, so a Paddle seller's earnings are lower than this figure by the tax and Paddle's fee.

**Chargebacks.** A chargeback is subtracted when it is opened, because that is when the provider takes the money. If you win it, the amount is added back on the day the provider returned it, as revenue and not as an order, so order counts and the average order are untouched. A Stripe inquiry (an early warning that has not become a chargeback) moves no money at any stage, including when it closes unescalated after 120 days, and is not counted. Stripe disputes are re-read for 120 days so a late decision is picked up.

The key is checked, stored encrypted and never shown again; it can read, never charge or refund. On connecting, the last 12 months arrive over the next minutes, and new payments within about ten minutes after that. Disconnecting removes the key and that provider's payments from the site.

**Crediting a payment to a visit.** A provider knows who paid, not which visit led to it, and Webyz keeps no cookie that could tell it. So the checkout has to carry the visit's id, which the script will hand you:

```js
const visit = await webyz.sessionId(); // null if there is none; never throws

// Stripe Checkout, on your server
stripe.checkout.sessions.create({ ...(visit ? { client_reference_id: visit } : {}), ... }); // or metadata: { webyz_session_id: visit }

// Stripe Payment Link
location.href = visit ? paymentLink + "?client_reference_id=" + encodeURIComponent(visit) : paymentLink;

// Paddle.js
Paddle.Checkout.open({ items, customData: { webyz_session_id: visit } });
```

`webyz.sessionId()` asks the server, because nothing is stored in the browser. The id is the random id of the current visit, which ends after 30 idle minutes, and is only ever given to the browser the visit belongs to.

**If people sign up first and pay later** (a free trial, a freemium plan), take the id at signup, not at checkout: store `await webyz.sessionId()` on the user's record when the account is created, and pass that stored value when you create the checkout days or weeks later. A visit that ended long ago is still credited, so the payment goes to the source that brought the signup, not to the bookmark the customer returned through. This is the pattern to use for any subscription product.

- A payment whose checkout carried the id of a visit that exists for the site is credited to that visit: its source, campaign, country and device. A refund follows the payment it reverses.
- **Renewals and repeat orders follow the customer.** A payment with no visit of its own is credited to the visit of the same provider customer's first credited payment. A subscription that began from a newsletter link keeps counting for the newsletter on every renewal, with nothing more to pass. The buyer is counted once.
- Every other payment is still counted in revenue and orders, and shown as **Unattributed** under the overview: customers whose first payment carried no id, and ids that match no visit. Nothing is guessed from email, time or amount.
- Revenue belongs to the day it was paid, and to the source of the visit it is credited to, however long ago that visit was. A source's row shows it in the expanded tables when the source also had visits in the period on screen; filtering by the source always includes it.
- The Payment providers card shows how many of the last 30 days' payments were credited to a visit. If it says none, the checkout is not passing the id.
- There is no visitor id that outlives a visit, by design: a visitor who comes back on another day and pays without a stored id is credited to that day's visit.
- **No double counting.** If your pages also send a revenue event, give it the provider's id as `order_id` (the Stripe charge, payment intent or checkout session id, or the Paddle transaction id). The payment replaces the event; without a matching `order_id` both are counted.
- If you use `client_reference_id` for something else, use the metadata key instead.

A self-hosted server needs `ENCRYPTION_KEY` set to store a provider key (see the configuration guide).

## Automatic events

Three things every site wants counted need no code beyond an attribute on the script tag.

- **Outbound links** (`data-outbound-links="true"`): a click on an `http(s)` link whose host differs from the page's sends `Outbound Link: Click` with the destination URL as `href` (fragment removed; query string too with `data-outbound-strip-query="true"`) and the link's visible label, up to 100 characters, as `text`, so two links to one URL can be told apart. Links are found by event delegation, so links added after load count without any code. Hosts listed in `data-outbound-ignore` are treated as internal; `*.example.com` covers every subdomain of the site, which otherwise count as outbound the way Plausible counts them. Middle clicks and modifier clicks are counted too. A second click on the same link within 500 ms (a double-click, or a re-click while the page is leaving) is not counted again. File downloads carry the link label as `text` as well. Navigation is held until the beacon is out or 300 ms, whichever is first: the request is sent with `keepalive`, so it survives the page being left, and a slow network never makes a link feel broken. The same cap applies to `data-analytics-event` links. The dashboard's Outbound links card and the Outbound page read these: destinations grouped by domain, each drilling into its URLs, and the pages the clicks came from, with visitors, clicks and the click-through rate over all visitors; the page adds totals, a trend and, under a destination filter, the sources, countries, devices and browsers of the sessions that clicked it. Clicking a destination filters the whole dashboard to sessions that clicked out to it (`outbound_domain` and `outbound_url` filters). The tick boxes under the snippet in site settings write these attributes for you.
- **File downloads** (`data-file-downloads="true"`): a click on a link whose path ends in a document, archive, media or installer extension (the same list Plausible and Umami use: pdf, xlsx, docx, zip, dmg, mp4, ... ) sends `File Download` with `href`. Give `data-file-types="pdf,csv"` to track only those. A link that is both outbound and a file counts once, as a download. They appear on the dashboard's Conversions card as the `File Download` custom event, with the files under its Properties tab; the `download` filter (which also takes `contains` for a type such as `.pdf`) narrows any view to sessions that downloaded a file, and the export menu has CSVs of files, file types and the pages downloaded from.
- **404 pages** (`data-track-404="true"`): a script cannot see the HTTP status, so your not-found template announces itself with `<meta name="webyz-404">` in its `<head>`. The script then sends a `404` event with the missing path as `page`. Make `404` a goal and the Properties tab lists which paths are missing.

A link that already carries `data-analytics-event` sends only that event, never two.

## Site search

Nothing to install. A pageview whose URL carries a search parameter is read as a search of your site: the first non-empty of `q`, `s`, `search`, `query`, `keyword`, `keywords` and `term` is the term (WordPress uses `s`, most search boxes `q`). The dashboard's Contents card lists the terms under Site search with visitors and searches, and the `search_term` filter narrows any view to the sessions that searched for one. If your site uses one of those parameters for something other than search, its values will show up there too.

## Single-page apps

The script wraps `history.pushState` and `replaceState` and listens to `popstate`, so route changes count as pageviews without any code. Apps that route on the URL fragment (`/#/settings`) set `data-hash-routing="true"`, which also counts `hashchange` and keeps the fragment in the recorded path. A pageview for the same URL twice in a row is ignored. To record one manually:

```js
webyz.pageview();          // current URL
webyz.pageview({ force: true }); // even if the URL has not changed
```

## Opt-out

A visitor can switch tracking off for your site from the browser console:

```js
webyz.optOut();  // stored in localStorage as "webyz-disabled"
webyz.optIn();
```

You can expose this as a button on your privacy page. The flag is the only thing the script ever writes to the browser, and only when asked.

## What is filtered

- Visitors with Do Not Track enabled, unless you set `data-respect-dnt="false"`.
- `localhost` and `file://` pages, unless `data-track-localhost="true"`.
- Headless browsers and user agents that identify as bots, crawlers, link previewers or HTTP libraries, both in the script and again on the server (the server uses the `ua-parser-js` bot database).
- Requests from known data-centre, hosting and VPN address ranges (`BOT_DATACENTER_FILTER`), because scripted browsers on rented servers send a real browser's user agent and the address is the only thing they cannot fake. The address is checked in memory and discarded, as for the geo lookup. Apple's iCloud Private Relay ranges are exempt, so iPhone users behind the relay are counted.
- Requests whose referrer is a known referrer-spam domain (`REFERRER_SPAM_LISTS`).
- Groups of traffic that behave like a browser farm: many single-pageview visits an hour sharing one screen size, browser and language, with no engagement from any of them (`BOT_CLUSTER_FILTER`). Flagged groups are dropped for 24 hours.

The dashboard shows how many requests were filtered in the selected period under the overview, split by reason on hover, so the filtering is checkable rather than taken on trust.
- Prerendered pages.

## Ingest responses

`POST /api/v1/track` answers `204` when the event was accepted. A malformed body is `400` with the failing field named, and an unknown site id is `404`, so a wrong snippet or integration is visible in the network tab. A site that has hit its plan limit gets `202` with nothing stored: a visitor's browser is not the place to surface a billing problem. The pixel `GET` always returns the image, whatever happens.

Events whose page hostname is not the site's domain, a subdomain of it, or localhost are dropped with `202` (`INGEST_HOSTNAME_CHECK`), so a site id copied from your snippet cannot be used to add traffic to your numbers. Use `data-domain` is not needed for subdomains; for one site served from unrelated domains, add each as its own site or turn the check off server-side.

Bounds: the body may be at most 16 KB; URLs 2,048 characters; titles 500; custom property values 500 characters each and at most 30 properties per event, strings, numbers or booleans only.

## Content Security Policy

If your site sets a CSP, allow the API origin in `script-src` (the script) and `connect-src` (the events):

```
script-src 'self' https://api.example.com;
connect-src 'self' https://api.example.com;
```

## Testing an install

Add `data-debug="true"`, open the console, and reload. You will see `[webyz] initialized` followed by `[webyz] sent` with the payload. On the Webyz setup screen the status flips to "first event received" within a few seconds.
