# Uptime monitoring

Webyz can request your pages on a schedule and tell you when one stops answering. There is nothing to install: a monitor is a URL, checked from the Webyz server, with an email when it goes down and another when it comes back.

It lives beside your analytics on purpose. The page that earns the money (checkout, sign-up, an API health endpoint) is worth watching, and you already have a dashboard open for that site.

## Adding a monitor

Open a site, choose **Uptime**, then **Add monitor**.

| Setting | Default | Notes |
| --- | --- | --- |
| URL | the site's home page | `http` or `https`, on port 80 or 443. No credentials are sent, so choose a page that works signed out |
| Name | the address | Shown in the list and in emails |
| Check | every 5 minutes | From every minute to once a day; the fastest your plan allows |
| Request | `GET` | `HEAD` is lighter; a few servers refuse it |
| Timeout | 10 seconds | 1 to 30. No answer in that time is a failed check |
| Slow above | off | A response slower than this many milliseconds is recorded as slow (degraded). It is not an outage and sends no email |
| Failures before down | 2 | How many checks in a row must fail before the monitor is down |
| Email | your address | Up to 10 addresses. Leave empty for no emails |

Owners and admins of a site manage its monitors; viewers can read them.

## What counts as down

A check fails when the request errors (DNS, connection, TLS), times out, or the final response is not a 2xx or 3xx status. An expired or mismatched certificate fails the check, so a lapsed certificate reads as down the day it lapses.

One failed check is not an outage. After a failure Webyz checks again a minute later, whatever the monitor's interval, and only when the configured number of checks in a row have failed is the monitor **down**. That opens an incident, dated from the first failed check, and sends the email. While it is down it is rechecked at least every five minutes; the first good check closes the incident and sends the recovery email with how long it lasted. You get those two emails per outage and nothing in between.

Redirects are followed, at most three, and the whole chain shares the one timeout. The response time is the time to the final response headers; the body is not downloaded.

## What you see

For each monitor: its state, uptime over the last 24 hours and 30 days, and the average response time. For the selected monitor, over 24 hours, 7, 30 or 90 days:

- **Uptime**: the share of checks that did not fail. It is rounded down, so a single failed check never shows as 100%.
- **Average and 95th percentile response time**, over checks that got an answer, with a chart.
- **Last 90 days**: one bar per day in the site's timezone. Green is a clean day, amber a day with failed checks that still held 99%, red anything worse, grey a day with no checks.
- **Incidents**: when each started, how long it lasted and what the check saw (`HTTP 503`, `Timed out after 10 s`, `TLS certificate expired`).

Check history is kept for 400 days. Checks are not events: they are never counted against your plan's events and never appear in your analytics. The checker sends no JavaScript-capable browser, so it does not run your tracking script either.

## Limits by plan

A plan sets how many monitors an account may have, counted across all its sites, and how often they may check. The pricing page lists the current numbers. If a plan change leaves an account with more monitors than it allows, the oldest stay active and the rest are kept, marked as not checked, until the account upgrades or deletes some. Nothing is deleted for you.

## One location, and what that means

Checks run from one place: the server Webyz runs on. That is enough to know that a page stopped answering, and it is honest to say what it cannot do: it cannot tell you that your site is unreachable from one country only, and a network problem at the checking server could look like an outage of yours.

Two things guard against the second. A failure has to repeat before anyone is told. And whenever a check fails, Webyz first asks a couple of well-known hosts; if none of them answers either, the problem is the checker's own network, so that round's failures are discarded: nothing is recorded against your monitor and no email is sent.

## Identifying the checker

Requests carry the user agent `WebyzUptime/1.0 (+https://webyz.io/docs/uptime)`. If a firewall or bot rule blocks it, the monitor will report the block (usually `HTTP 403`) as down; allow that user agent for the monitored URL.

## Self-hosting

Uptime monitoring is part of the API and needs no extra service: the `uptime-checks` job runs every minute in the API process. Two settings, both optional ([configuration](configuration.md)):

- `UPTIME_CHECKS=off` stops the scheduler.
- `UPTIME_CANARY_URLS` replaces the hosts used for the own-network check (comma-separated), or `off` to skip it, for a server that cannot reach the defaults.

The checker refuses private, loopback, link-local and other non-public addresses, for the monitor URL and for every redirect, and connects only to the address it validated. A monitor therefore cannot be pointed at services inside your network. This is deliberate and has no switch: to watch an internal service, expose a public health URL for it.
