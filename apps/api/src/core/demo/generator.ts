import { classifyChannel } from "../../ingest/helpers/channel.js";
import { DOWNLOAD_EVENT_NAME, OUTBOUND_EVENT_NAME } from "../../db/clickhouse/filters.js";
import { toClickHouseDateTime64 } from "../../utils/time.js";
import {
  BROWSERS_BY_DEVICE,
  DEMO_CURRENCY,
  DEMO_DOMAIN,
  DEVICES,
  DOWNLOADS,
  EXIT,
  GEO,
  OS_BY_DEVICE,
  OUTBOUND_LINKS,
  PAGES,
  PAID_SHARE,
  PLAN_PRICES,
  PURCHASE_EVENT_NAME,
  SCREENS_BY_DEVICE,
  SOURCES,
  SPIKE_SOURCES,
  nextPages,
  type Source,
  type Weighted,
} from "./demo.config.js";

/**
 * The demo site's traffic, as a pure function of time.
 *
 * Every session is derived from the minute it starts in and nothing else, so
 * the same minute always yields the same sessions, ids included. That is what
 * lets the job write traffic as it "happens": each run asks for the rows whose
 * timestamps fall in the window since the last run, a session row is written
 * once, in the window its last activity falls in, and a window generated
 * twice produces identical rows rather than different ones.
 *
 * Rows have the shape ingest writes (db/clickhouse/event.ts, session.ts,
 * engagement.ts); the channel comes from the real classifier.
 */

const MINUTE = 60;
const DAY = 86_400;
/** No session outlives this, so a window only has to look this far back for sessions still running. */
export const MAX_SESSION_SECONDS = 30 * MINUTE;
const MAX_PAGES = 9;

type Rng = () => number;

const hash32 = (text: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
};

const rngFor = (key: string): Rng => {
  let a = hash32(key);
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const pick = <T>(rng: Rng, weighted: Weighted<T>): T => {
  let total = 0;
  for (const [, weight] of weighted) total += weight;
  let roll = rng() * total;
  for (const [value, weight] of weighted) {
    roll -= weight;
    if (roll <= 0) return value;
  }
  return weighted[weighted.length - 1][0];
};

const between = (rng: Rng, min: number, max: number) => min + Math.floor(rng() * (max - min + 1));

const uuid = (rng: Rng) => {
  let hex = "";
  for (let i = 0; i < 4; i++) hex += Math.floor(rng() * 0x100000000).toString(16).padStart(8, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

/** Share of a day's sessions per UTC hour: a worldwide audience, busiest in the European afternoon. */
const HOUR_SHAPE = [
  2.2, 1.9, 1.8, 1.9, 2.2, 2.7, 3.3, 4.0, 4.7, 5.2, 5.5, 5.7, 5.9, 6.2, 6.4, 6.3, 6.0, 5.6, 5.1, 4.6, 4.0, 3.5, 2.9, 2.4,
].map((weight, _, all) => weight / all.reduce((sum, w) => sum + w, 0));

const SPIKE_CHANCE = 1 / 28;

/** A day when a post catches on: more traffic, most of the extra from one place, with a smaller echo the day after. */
export const spikeFor = (day: number): { factor: number; source: Source } | null => {
  const roll = (d: number) => rngFor(`spike:${d}`);
  const today = roll(day);
  if (today() < SPIKE_CHANCE) return { factor: 1.9 + today() * 0.9, source: SPIKE_SOURCES[Math.floor(today() * SPIKE_SOURCES.length)] };
  const yesterday = roll(day - 1);
  if (yesterday() < SPIKE_CHANCE) {
    yesterday();
    return { factor: 1.35, source: SPIKE_SOURCES[Math.floor(yesterday() * SPIKE_SOURCES.length)] };
  }
  return null;
};

/** Sessions expected on a UTC day: a slow wave, quieter weekends, day-to-day noise, the odd spike. */
export const sessionsPerDay = (day: number) => {
  const wave = 1 + 0.16 * Math.sin((2 * Math.PI * day) / 120);
  const weekday = (day + 4) % 7; // day 0 (1 Jan 1970) was a Thursday; 0 is Sunday
  const weekend = weekday === 0 || weekday === 6 ? 0.64 : 1;
  const noise = 0.9 + rngFor(`noise:${day}`)() * 0.2;
  return 1_650 * wave * weekend * noise * (spikeFor(day)?.factor ?? 1);
};

const poisson = (rng: Rng, mean: number) => {
  const limit = Math.exp(-mean);
  let count = 0;
  let product = rng();
  while (product > limit) {
    count += 1;
    product *= rng();
  }
  return count;
};

type Profile = {
  userId: string;
  device: string;
  browser: { family: string; version: string };
  os: { family: string; version: string };
  screen: string;
  geo: (typeof GEO)[number][0];
};

const profileFor = (key: string): Profile => {
  const rng = rngFor(`visitor:${key}`);
  const userId = uuid(rng);
  const device = pick(rng, DEVICES);
  const os = pick(rng, OS_BY_DEVICE[device]);
  // Safari exists on Apple systems only; anything else picked for one becomes Chrome.
  let browser = pick(rng, BROWSERS_BY_DEVICE[device]);
  const apple = os.family === "macOS" || os.family === "iOS";
  if (!apple && browser.family.includes("Safari")) browser = BROWSERS_BY_DEVICE[device].find(([b]) => b.family === "Chrome")![0];
  if (os.family === "iOS" && browser.family === "Samsung Internet") browser = BROWSERS_BY_DEVICE[device][0][0];
  return { userId, device, browser, os, screen: pick(rng, SCREENS_BY_DEVICE[device]), geo: pick(rng, GEO) };
};

export type DemoEvent = {
  eventId: string;
  type: "pageview" | "event";
  name: string;
  timestamp: number;
  path: string;
  referrer: string;
  utm: boolean;
  metaKeys: string[];
  metaValues: string[];
  /** A paid event: the amount in USD, the demo site's reporting currency. */
  revenue?: number;
  orderId?: string;
};

export type DemoEngagement = { timestamp: number; path: string; engagedMs: number; scrollDepth: number };

export type DemoSession = {
  sessionId: string;
  profile: Profile;
  source: Source;
  start: number;
  end: number;
  entryPage: string;
  exitPage: string;
  pageViews: number;
  events: DemoEvent[];
  engagements: DemoEngagement[];
};

/** How long a page holds someone, in seconds: mostly short, sometimes a long read. */
const dwell = (rng: Rng, path: string) => {
  const long = path.startsWith("/blog/") || path.startsWith("/docs/");
  const base = long ? between(rng, 25, 260) : between(rng, 6, 95);
  return rng() < 0.12 ? base * 2 : base;
};

const buildSession = (minute: number, index: number): DemoSession => {
  const rng = rngFor(`session:${minute}:${index}`);
  const day = Math.floor(minute / DAY);
  const sessionId = uuid(rng);
  // One visitor in eight has been here earlier the same day: drawn from a
  // small daily pool, so visitors run below visits as they do on a real site.
  const profile = profileFor(rng() < 0.125 ? `day:${day}:${between(rng, 0, 139)}` : `once:${minute}:${index}`);

  const spike = spikeFor(day);
  const source = spike && rng() < (spike.factor - 1) / spike.factor ? spike.source : pick(rng, SOURCES);

  const start = minute + between(rng, 0, MINUTE - 1);
  const events: DemoEvent[] = [];
  const engagements: DemoEngagement[] = [];
  const custom = (name: string, timestamp: number, path: string, props: Record<string, string>) =>
    events.push({
      eventId: uuid(rng), type: "event", name, timestamp, path, referrer: "", utm: false,
      metaKeys: Object.keys(props), metaValues: Object.values(props),
    });

  const entryPage = pick(rng, source.landing);
  let path = entryPage;
  let cursor = start;
  let pageViews = 0;
  let exitPage = entryPage;
  let end = start;
  // People on phones give up sooner.
  const patience = profile.device === "mobile" ? 0.8 : 1;

  while (pageViews < MAX_PAGES && cursor - start < MAX_SESSION_SECONDS - 10 * MINUTE) {
    events.push({
      eventId: uuid(rng), type: "pageview", name: "pageview", timestamp: cursor, path,
      referrer: pageViews === 0 ? source.referrer : DEMO_DOMAIN, utm: pageViews === 0, metaKeys: [], metaValues: [],
    });
    pageViews += 1;
    exitPage = path;

    const stay = dwell(rng, path);
    const half = cursor + Math.max(1, Math.floor(stay / 2));
    if (path === "/pricing" && rng() < 0.3) custom("Pricing: Toggle", half, path, { billing: rng() < 0.62 ? "yearly" : "monthly" });
    if (path === "/" && rng() < 0.11) custom("Tour Video: Play", half, path, {});
    if (path === "/signup" && rng() < 0.15) {
      const plan = pick(rng, [["team", 55], ["solo", 30], ["company", 15]]);
      custom("Signup", half, path, { plan });
      // Some signups pay on the spot. Drawn from a generator of its own, so
      // adding revenue changed no session that existed before it.
      const pay = rngFor(`purchase:${minute}:${index}`);
      if (pay() < PAID_SHARE[plan]) {
        const yearly = pay() < 0.3;
        events.push({
          eventId: uuid(pay), type: "event", name: PURCHASE_EVENT_NAME, timestamp: half + between(pay, 20, 90), path,
          referrer: "", utm: false, metaKeys: ["plan", "billing"], metaValues: [plan, yearly ? "yearly" : "monthly"],
          revenue: PLAN_PRICES[plan] * (yearly ? 10 : 1),
          orderId: `LK-${uuid(pay).slice(0, 8).toUpperCase()}`,
        });
      }
    }
    if (path === "/resources/sprint-template" && rng() < 0.34) custom(DOWNLOAD_EVENT_NAME, half, path, { href: pick(rng, DOWNLOADS) });
    if ((path.startsWith("/blog/") || path.startsWith("/docs") || path === "/integrations" || path === "/") && rng() < 0.07) {
      const link = pick(rng, OUTBOUND_LINKS);
      custom(OUTBOUND_EVENT_NAME, half, path, { href: link.href, text: link.text });
    }

    // Most pages report their engagement when left; one in six never does
    // (the tab is killed, the report is blocked), exactly as in real traffic.
    if (rng() < 0.84) {
      const engagedMs = Math.round(stay * (0.45 + rng() * 0.5) * 1000);
      engagements.push({ timestamp: cursor + stay, path, engagedMs, scrollDepth: Math.min(100, between(rng, 18, 115)) });
      end = cursor + stay;
    } else {
      end = Math.max(end, events[events.length - 1].timestamp);
    }

    const options = nextPages(path);
    const next = pick(rng, options.map(([to, weight]): [string, number] => [to, to === EXIT ? weight : weight * patience]));
    if (next === EXIT) break;
    path = next;
    cursor += stay + between(rng, 1, 4);
  }

  events.sort((a, b) => a.timestamp - b.timestamp);
  return { sessionId, profile, source, start, end, entryPage, exitPage, pageViews, events, engagements };
};

/** Every session that starts in the minute beginning at `minute` (Unix seconds, a multiple of 60). */
export const sessionsStartingIn = (minute: number): DemoSession[] => {
  const day = Math.floor(minute / DAY);
  const hour = Math.floor((minute % DAY) / 3600);
  const count = poisson(rngFor(`minute:${minute}`), (sessionsPerDay(day) * HOUR_SHAPE[hour]) / 60);
  return Array.from({ length: count }, (_, index) => buildSession(minute, index));
};

export type DemoRows = {
  sessions: Record<string, unknown>[];
  events: Record<string, unknown>[];
  engagements: Record<string, unknown>[];
};

/**
 * The rows whose time falls in (after, until], both Unix seconds: events and
 * engagements by their own timestamp, a session by its last activity, so it
 * is written once and complete.
 */
export const rowsForWindow = (websiteId: string, after: number, until: number): DemoRows => {
  const rows: DemoRows = { sessions: [], events: [], engagements: [] };
  const inWindow = (t: number) => t > after && t <= until;
  const first = Math.floor((after - MAX_SESSION_SECONDS) / MINUTE) * MINUTE;

  for (let minute = first; minute <= until; minute += MINUTE) {
    for (const session of sessionsStartingIn(minute)) {
      const { profile, source } = session;
      const geo = profile.geo;

      for (const event of session.events) {
        if (!inWindow(event.timestamp)) continue;
        rows.events.push({
          event_id: event.eventId,
          website_id: websiteId,
          session_id: session.sessionId,
          user_id: profile.userId,
          event_type: event.type,
          event_name: event.name,
          timestamp: event.timestamp,
          url_path: event.path,
          url_query: "",
          referrer_path: "",
          referrer_query: "",
          referrer_domain: event.referrer,
          page_title: PAGES[event.path] ?? "",
          hostname: DEMO_DOMAIN,
          browser: profile.browser.family,
          os: profile.os.family,
          device_type: profile.device,
          screen: profile.screen,
          language: geo.language,
          country: geo.country,
          sub_division_1: geo.region,
          sub_division_2: "",
          city: geo.city,
          utm_source: event.utm ? (source.utmSource ?? "") : "",
          utm_medium: event.utm ? (source.utmMedium ?? "") : "",
          utm_campaign: event.utm ? (source.utmCampaign ?? "") : "",
          utm_content: "",
          utm_term: "",
          "meta.key": event.metaKeys,
          "meta.value": event.metaValues,
          ...(event.revenue
            ? {
                revenue_amount: event.revenue.toFixed(4),
                revenue_currency: DEMO_CURRENCY,
                revenue_source_amount: event.revenue.toFixed(4),
                revenue_source_currency: DEMO_CURRENCY,
                order_id: event.orderId ?? "",
              }
            : {}),
        });
      }

      for (const engagement of session.engagements) {
        if (!inWindow(engagement.timestamp)) continue;
        rows.engagements.push({
          website_id: websiteId,
          session_id: session.sessionId,
          user_id: profile.userId,
          timestamp: engagement.timestamp,
          url_path: engagement.path,
          engaged_ms: engagement.engagedMs,
          scroll_depth: engagement.scrollDepth,
        });
      }

      if (!inWindow(session.end)) continue;
      rows.sessions.push({
        session_id: session.sessionId,
        website_id: websiteId,
        user_id: profile.userId,
        start_time: session.start,
        end_time: session.end,
        duration_seconds: session.end - session.start,
        entry_page: session.entryPage,
        exit_page: session.exitPage,
        page_views: session.pageViews,
        events: session.events.length,
        engaged_seconds: Math.round(session.engagements.reduce((sum, e) => sum + e.engagedMs, 0) / 1000),
        scroll_depth: session.engagements.reduce((max, e) => Math.max(max, e.scrollDepth), 0),
        hostname: DEMO_DOMAIN,
        browser_family: profile.browser.family,
        browser_version: profile.browser.version,
        os_family: profile.os.family,
        os_version: profile.os.version,
        device_type: profile.device,
        device_brand: "",
        screen: profile.screen,
        language: geo.language,
        country: geo.country,
        sub_division_1: geo.region,
        sub_division_2: "",
        city: geo.city,
        channel: classifyChannel({ utmMedium: source.utmMedium, utmSource: source.utmSource, referrerDomain: source.referrer }),
        referrer_domain: source.referrer,
        utm_source: source.utmSource ?? "",
        utm_medium: source.utmMedium ?? "",
        utm_campaign: source.utmCampaign ?? "",
        utm_content: "",
        utm_term: "",
        updated_at: toClickHouseDateTime64(new Date(session.end * 1000)),
      });
    }
  }

  return rows;
};
