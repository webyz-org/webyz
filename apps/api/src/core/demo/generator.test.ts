import { test } from "node:test";
import assert from "node:assert/strict";

import { classifyChannel } from "../../ingest/helpers/channel.js";
import { EXIT, FUNNELS, GOALS, PAGES, SOURCES, SPIKE_SOURCES, nextPages } from "./demo.config.js";
import { MAX_SESSION_SECONDS, rowsForWindow, sessionsPerDay, sessionsStartingIn, spikeFor } from "./generator.js";

const SITE = "00000000-0000-4000-a000-000000000001";
// 12:00 UTC on 2 Dec 2026, a Wednesday.
const NOON = Date.UTC(2026, 11, 2, 12) / 1000;
const DAY = 86_400;

test("the same minute always yields the same sessions", () => {
  assert.deepEqual(sessionsStartingIn(NOON), sessionsStartingIn(NOON));
  assert.notDeepEqual(sessionsStartingIn(NOON), sessionsStartingIn(NOON + 60));
});

test("windows partition time: split anywhere, every row is written exactly once", () => {
  const whole = rowsForWindow(SITE, NOON, NOON + 7200);
  const cuts = [NOON, NOON + 61, NOON + 1800, NOON + 1815, NOON + 5000, NOON + 7200];
  const parts = cuts.slice(1).map((to, i) => rowsForWindow(SITE, cuts[i], to));

  for (const table of ["sessions", "events", "engagements"] as const) {
    const key = (row: Record<string, unknown>) =>
      table === "events" ? String(row.event_id) : table === "sessions" ? String(row.session_id) : `${row.session_id}:${row.timestamp}:${row.url_path}`;
    const split = parts.flatMap((part) => part[table].map(key)).sort();
    assert.deepEqual(split, whole[table].map(key).sort(), table);
    assert.equal(new Set(split).size, split.length, `${table} has no duplicate`);
  }
  assert.ok(whole.sessions.length > 50, "two busy hours hold real volume");
});

test("no row carries a time outside its window", () => {
  const after = NOON;
  const until = NOON + 600;
  const rows = rowsForWindow(SITE, after, until);
  for (const event of rows.events) assert.ok((event.timestamp as number) > after && (event.timestamp as number) <= until);
  for (const session of rows.sessions) assert.ok((session.end_time as number) > after && (session.end_time as number) <= until);
});

test("a session row agrees with its own events", () => {
  for (let minute = NOON; minute < NOON + 3600; minute += 60) {
    for (const session of sessionsStartingIn(minute)) {
      const pageviews = session.events.filter((e) => e.type === "pageview");
      assert.equal(session.pageViews, pageviews.length);
      assert.equal(session.entryPage, pageviews[0].path);
      assert.equal(session.exitPage, pageviews[pageviews.length - 1].path);
      assert.equal(session.events[0].timestamp, session.start, "the first event opens the session");
      assert.ok(session.end - session.start <= MAX_SESSION_SECONDS, "no session outlives the lookback");
      for (const event of session.events) assert.ok(event.timestamp >= session.start && event.timestamp <= session.end);
      for (const e of session.engagements) assert.ok(e.timestamp <= session.end && e.scrollDepth <= 100 && e.engagedMs > 0);
      assert.match(session.sessionId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
    }
  }
});

test("a day's volume follows the expected rate, and weekends are quieter", () => {
  const dayStart = Math.floor(NOON / DAY) * DAY;
  let count = 0;
  for (let minute = dayStart; minute < dayStart + DAY; minute += 60) count += sessionsStartingIn(minute).length;
  const expected = sessionsPerDay(dayStart / DAY);
  assert.ok(Math.abs(count - expected) / expected < 0.1, `${count} sessions against ${Math.round(expected)} expected`);

  // Find a week without a spike, then compare its Saturday with its Wednesday.
  let wednesday = dayStart / DAY;
  while ([0, 1, 2, 3].some((d) => spikeFor(wednesday + d))) wednesday += 7;
  assert.ok(sessionsPerDay(wednesday + 3) < sessionsPerDay(wednesday) * 0.8);
});

test("every page the model can reach is a page the site has", () => {
  const landing = [...SOURCES.map(([s]) => s), ...SPIKE_SOURCES].flatMap((s) => s.landing.map(([p]) => p));
  const reachable = new Set([...landing, ...Object.keys(PAGES).flatMap((p) => nextPages(p).map(([to]) => to))]);
  reachable.delete(EXIT);
  for (const path of reachable) assert.ok(PAGES[path], `${path} has a title`);
});

test("goals and funnels name things the traffic contains", () => {
  const rows = rowsForWindow(SITE, NOON - DAY, NOON + DAY);
  const eventNames = new Set(rows.events.filter((e) => e.event_type === "event").map((e) => e.event_name));
  const paths = new Set(rows.events.map((e) => e.url_path));
  const steps = [...GOALS, ...FUNNELS.flatMap((f) => f.steps)];
  for (const step of steps) {
    if (step.eventName) assert.ok(eventNames.has(step.eventName), `event ${step.eventName} occurs`);
    if (step.pagePath) assert.ok(paths.has(step.pagePath), `page ${step.pagePath} is visited`);
  }
});

test("sources land in the channels the dashboard groups them under", () => {
  const channelOf = (referrer: string, utmSource?: string, utmMedium?: string) =>
    classifyChannel({ referrerDomain: referrer, utmSource, utmMedium });
  assert.equal(channelOf("google.com"), "Organic Search");
  assert.equal(channelOf("google.com", "google", "cpc"), "Paid Search");
  assert.equal(channelOf("chatgpt.com", "chatgpt.com"), "AI Assistants");
  assert.equal(channelOf("", "newsletter", "email"), "Email");
  const channels = new Set(rowsForWindow(SITE, NOON, NOON + 3 * 3600).sessions.map((s) => s.channel));
  for (const expected of ["Organic Search", "Direct", "Organic Social", "Paid Search", "AI Assistants"]) assert.ok(channels.has(expected), expected);
});

test("some signups pay: a Subscription follows its Signup with an amount, a plan and its own order id", () => {
  // Paying signups are rare, so look over two days.
  const rows = rowsForWindow(SITE, NOON - 2 * DAY, NOON).events;
  const paid = rows.filter((event) => event.event_name === "Subscription");
  assert.ok(paid.length > 0, "two days hold at least one paid signup");

  const signups = rows.filter((event) => event.event_name === "Signup");
  assert.ok(paid.length < signups.length, "not every signup pays");
  for (const event of paid) {
    assert.equal(event.revenue_currency, "USD");
    assert.equal(event.revenue_amount, event.revenue_source_amount);
    assert.ok(Number(event.revenue_amount) > 0);
    assert.match(String(event.order_id), /^LK-[0-9A-F]{8}$/);
    const signup = signups.find((s) => s.session_id === event.session_id);
    assert.ok(signup, "paid in the session that signed up");
    assert.ok((event.timestamp as number) > (signup!.timestamp as number));
    const plan = (signup!["meta.value"] as string[])[0];
    assert.deepEqual((event["meta.key"] as string[]), ["plan", "billing"]);
    assert.equal((event["meta.value"] as string[])[0], plan);
  }
  assert.equal(new Set(paid.map((event) => event.order_id)).size, paid.length);
  // Every other event carries no revenue columns at all.
  assert.ok(rows.filter((event) => event.event_name !== "Subscription").every((event) => !("revenue_amount" in event)));
});
