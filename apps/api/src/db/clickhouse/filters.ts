/**
 * Dashboard drill-down filters (Plausible style): clicking a breakdown row
 * narrows every query on the page to sessions matching that value.
 *
 * This is an allowlist on purpose. The filter key selects a fixed SQL
 * expression, the value is always bound as a query parameter, so a filter can
 * never inject SQL. Each expression matches the *display label* the breakdown
 * renders ("Chrome 120", "(direct)", "Direct"), so the frontend sends back
 * exactly the name the user clicked with no client-side parsing.
 *
 * Every filter carries an operator. `is` is the click-to-drill default; the
 * others exist for the manual filter form and the API: `is_not`, `contains`
 * and `not_contains` (both case-insensitive substring matches). Over the wire
 * the operator is a value prefix (see `parseFilterValue`), so `f.page=/pricing`
 * keeps working unchanged.
 */

import {
  AI_ASSISTANT_CHANNEL,
  AI_ASSISTANT_HOSTS,
} from "../../ingest/helpers/ai-assistants.js";
import { shortVersionLabel } from "../../utils/version.js";

export type FilterOperator = "is" | "is_not" | "contains" | "not_contains";

export type FilterCondition = { op: FilterOperator; value: string };

/**
 * The channel label as the dashboard renders it. Old rows store '' for direct
 * traffic. Sessions recorded before the AI Assistants channel existed were
 * classified Referral (assistant referrer) or Other Campaign (assistant
 * utm_source, no referrer); the same host list regroups them here, so the
 * channel covers history and a host added to the list applies backwards.
 * Every other stored channel is final: a paid medium still wins.
 */
const AI_HOSTS_SQL = `[${AI_ASSISTANT_HOSTS.map((host) => {
  if (!/^[a-z0-9.-]+$/.test(host)) throw new Error(`bad AI assistant host: ${host}`);
  return `'${host}'`;
}).join(", ")}]`;

const UTM_SOURCE_HOST_SQL =
  "if(startsWith(lower(trimBoth(utm_source)), 'www.'), substring(lower(trimBoth(utm_source)), 5), lower(trimBoth(utm_source)))";

export const CHANNEL_SPEC = {
  columns: ["channel", "referrer_domain", "utm_source"],
  expr:
    "multiIf(channel = '', 'Direct', " +
    `channel IN ('Referral', 'Other Campaign') AND (has(${AI_HOSTS_SQL}, lower(referrer_domain)) OR has(${AI_HOSTS_SQL}, ${UTM_SOURCE_HOST_SQL})), '${AI_ASSISTANT_CHANNEL}', ` +
    "channel)",
};

type FilterSpec = {
  /** Session columns that must survive argMax deduplication for the match. */
  columns: string[];
  /** SQL expression producing the display label, evaluated over deduped rows. */
  expr: string;
};

const col = (column: string): FilterSpec => ({ columns: [column], expr: column });

/**
 * A version column cut to major.minor, the SQL twin of `shortVersion` in
 * utils/version.ts: the leading digits and at most one more dot part, or the
 * value unchanged when it does not start with a digit ("Unknown").
 */
export const VERSION_SQL = (column: string) =>
  `if(match(trimBoth(${column}), '^[0-9]'), extract(trimBoth(${column}), '^[0-9]+(?:[.][0-9]+)?'), trimBoth(${column}))`;

/**
 * "<browser> <major.minor>" and "<os> <major.minor>", as the version
 * breakdowns render them and imported rows are labelled (utils/version.ts).
 */
export const BROWSER_VERSION_SPEC = {
  columns: ["browser_family", "browser_version"],
  expr: `concat(browser_family, ' ', ${VERSION_SQL("browser_version")})`,
};
export const OS_VERSION_SPEC = {
  columns: ["os_family", "os_version"],
  expr: `concat(os_family, ' ', ${VERSION_SQL("os_version")})`,
};

/** Filter keys whose values are version labels, normalised before matching. */
const VERSION_FILTER_KEYS = new Set(["browser_version", "os_version"]);

const SESSION_FILTERS = {
  browser: col("browser_family"),
  browser_version: BROWSER_VERSION_SPEC,
  os: col("os_family"),
  os_version: OS_VERSION_SPEC,
  // Matches the display expression in breakdown.ts, which folds case.
  device: { columns: ["device_type"], expr: "initcap(lower(device_type))" },
  screen: col("screen"),
  language: col("language"),
  entry_page: col("entry_page"),
  exit_page: col("exit_page"),
  // Match on the rendered label, which regroups old rows (CHANNEL_SPEC).
  channel: CHANNEL_SPEC,
  source: {
    columns: ["referrer_domain"],
    expr: "if(referrer_domain = '', '(direct)', referrer_domain)",
  },
  utm_source: col("utm_source"),
  utm_medium: col("utm_medium"),
  utm_campaign: col("utm_campaign"),
  utm_content: col("utm_content"),
  utm_term: col("utm_term"),
  country: col("country"),
  region: col("sub_division_1"),
  city: col("city"),
  hostname: col("hostname"),
} satisfies Record<string, FilterSpec>;

export type SessionFilterKey = keyof typeof SESSION_FILTERS;

/**
 * Outbound link clicks are the tracker's `Outbound Link: Click` event with
 * the destination in the `href` property (docs/tracker.md). The three
 * expressions below are the only place that shape is written down: the
 * outbound report groups by them and the filters match against them, so a
 * row's label always filters back to exactly that row.
 */
export const OUTBOUND_EVENT_NAME = "Outbound Link: Click";

/**
 * File downloads are the same shape: the tracker's `File Download` event
 * with the file's URL in `href`. The outbound report serves both, chosen by
 * a `kind`, so downloads get the same groupings, totals and trend.
 */
export const DOWNLOAD_EVENT_NAME = "File Download";

export type LinkEventKind = "outbound" | "download";

export const LINK_EVENT_NAMES: Record<LinkEventKind, string> = {
  outbound: OUTBOUND_EVENT_NAME,
  download: DOWNLOAD_EVENT_NAME,
};

export const isLinkEventKind = (value: string): value is LinkEventKind =>
  value === "outbound" || value === "download";

/** The destination URL, read from the parallel meta arrays ('' when absent). */
export const OUTBOUND_HREF_EXPR = "meta.value[indexOf(meta.key, 'href')]";

/**
 * The destination's host without a leading www., so links to example.com and
 * www.example.com sit under one row. `domainWithoutWWW()` drops the scheme,
 * port, credentials and path and yields '' for anything that is not a URL.
 * (Not `cutWWW(domain(...))`: cutWWW takes a URL, and given a bare host it
 * returns it unchanged, verified against ClickHouse 24.8.)
 */
export const OUTBOUND_DOMAIN_EXPR = `domainWithoutWWW(${OUTBOUND_HREF_EXPR})`;

/** Each link filter: the expression it matches and the event it lives on. */
const LINK_FILTERS = {
  outbound_domain: { expr: OUTBOUND_DOMAIN_EXPR, kind: "outbound" },
  outbound_url: { expr: OUTBOUND_HREF_EXPR, kind: "outbound" },
  download: { expr: OUTBOUND_HREF_EXPR, kind: "download" },
} as const satisfies Record<string, { expr: string; kind: LinkEventKind }>;

export type OutboundFilterKey = keyof typeof LINK_FILTERS;

const isOutboundKey = (key: string): key is OutboundFilterKey => key in LINK_FILTERS;

/**
 * `page`, `event` and the link keys are not session attributes: they
 * restrict to sessions that viewed the page, fired the custom event, clicked
 * out to the destination or downloaded the file, at least once, via the
 * events table. A `goal` filter from the API is resolved by the controller
 * into `page` or `event` before it gets here.
 */
/**
 * Query string parameters read as a site search term, in order: the common
 * search-box names, WordPress's `s` included. A page view whose URL carries
 * one is a search; the first non-empty one is the term.
 */
export const SEARCH_PARAMS = ["q", "s", "search", "query", "keyword", "keywords", "term"] as const;

/** The site search term of a pageview ('' for none), from `url_query`. */
export const SEARCH_TERM_EXPR = `trimBoth(decodeURLFormComponent(arrayFirst(x -> x != '', [${SEARCH_PARAMS.map(
  (p) => `extractURLParameter(concat('?', url_query), '${p}')`,
).join(", ")}])))`;

/**
 * Pageview columns filtered like `page`: restrict to sessions with a
 * pageview whose value matches. The title is what the tab said; the search
 * term comes from the URL (SEARCH_TERM_EXPR).
 */
const PAGEVIEW_FILTERS = {
  page: "url_path",
  title: "page_title",
  search_term: SEARCH_TERM_EXPR,
} as const;

export type EventFilterKey = keyof typeof PAGEVIEW_FILTERS | "event" | OutboundFilterKey;
export type FilterKey = SessionFilterKey | EventFilterKey;

export type AnalyticsFilters = Partial<Record<FilterKey, FilterCondition>>;

export const FILTER_KEYS = [
  ...(Object.keys(SESSION_FILTERS) as SessionFilterKey[]),
  "page",
  "title",
  "search_term",
  "event",
  "outbound_domain",
  "outbound_url",
  "download",
] as const satisfies readonly FilterKey[];

export const isFilterKey = (key: string): key is FilterKey =>
  (FILTER_KEYS as readonly string[]).includes(key);

/**
 * Wire format of one filter value. The operator is a prefix so equality, the
 * overwhelmingly common case, stays a bare value:
 *
 *   /pricing      is
 *   !/pricing     is not
 *   ~pricing      contains
 *   !~pricing     does not contain
 *   =!literal     is, for a value that itself starts with ! ~ or =
 *   !=~literal    is not, same escape after the operator marker
 */
export const parseFilterValue = (raw: string): FilterCondition | null => {
  let op: FilterOperator = "is";
  let value = raw;
  if (raw.startsWith("!~")) {
    op = "not_contains";
    value = raw.slice(2);
  } else if (raw.startsWith("!")) {
    op = "is_not";
    value = raw.slice(1);
  } else if (raw.startsWith("~")) {
    op = "contains";
    value = raw.slice(1);
  }
  // A leading "=" after the operator marker escapes a literal that itself
  // starts with ! ~ or =, for every operator alike.
  if (value.startsWith("=")) value = value.slice(1);
  if (value === "") return null;
  return { op, value };
};

/** Inverse of parseFilterValue, for links and saved segments. */
const OPERATOR_MARKER: Record<FilterOperator, string> = {
  is: "",
  is_not: "!",
  contains: "~",
  not_contains: "!~",
};

export const formatFilterValue = ({ op, value }: FilterCondition): string =>
  `${OPERATOR_MARKER[op]}${/^[!~=]/.test(value) ? "=" : ""}${value}`;

const isNegative = (op: FilterOperator) => op === "is_not" || op === "not_contains";

/**
 * Predicate for `expr <op> {param}`. Substring matches fold case, because a
 * person typing "pricing" means every page with pricing in it.
 */
export const predicate = (expr: string, op: FilterOperator, param: string): string => {
  switch (op) {
    case "is":
      return `${expr} = {${param}:String}`;
    case "is_not":
      return `${expr} != {${param}:String}`;
    case "contains":
      return `positionCaseInsensitive(${expr}, {${param}:String}) > 0`;
    case "not_contains":
      return `positionCaseInsensitive(${expr}, {${param}:String}) = 0`;
  }
};

/**
 * SQL fragments for the query window, because callers bind their time bounds
 * under different names and types (UInt32 epoch vs DateTime).
 */
export type TimeExprs = { fromExpr: string; toExpr: string };

/** The common case: `from`/`to` bound as Unix seconds. */
export const UNIX_TIME_EXPRS: TimeExprs = {
  fromExpr: "fromUnixTimestamp({from:UInt32})",
  toExpr: "fromUnixTimestamp({to:UInt32})",
};

export type BuiltSessionFilters = {
  /** Extra columns the dedupe CTE must carry (argMax) for the predicates. */
  columns: string[];
  /** Predicates to apply over the deduped rows. */
  clauses: string[];
  /** "" or `AND session_id [NOT] IN (...)` clauses for the page/event filters. */
  pageRestriction: string;
};

/**
 * `AND session_id IN (...)` (or NOT IN, for a negative operator) over the
 * events table. A negative page filter means "sessions that never viewed a
 * matching page", which is what "page is not /x" reads as on a dashboard.
 */
const eventsRestriction = (
  matcher: string,
  negative: boolean,
  time: TimeExprs,
): string => `
        AND session_id ${negative ? "NOT IN" : "IN"} (
          SELECT DISTINCT session_id
          FROM events
          WHERE website_id = {websiteId:String}
            AND ${matcher}
            AND timestamp >= ${time.fromExpr}
            AND timestamp <  ${time.toExpr}
        )`;

/**
 * Translate filters into SQL pieces for a sessions-table query, binding every
 * value into `queryParams` under a `flt_` prefixed name. The caller must bind
 * `websiteId` and the time bounds referenced by `time` itself.
 */
export const buildSessionFilters = (
  filters: AnalyticsFilters | undefined,
  queryParams: Record<string, unknown>,
  time: TimeExprs = UNIX_TIME_EXPRS,
): BuiltSessionFilters => {
  const columns = new Set<string>();
  const clauses: string[] = [];
  let pageRestriction = "";

  for (const [key, condition] of Object.entries(filters ?? {})) {
    if (!condition || condition.value === "") continue;
    const { op, value } = condition;
    const positiveOp: FilterOperator =
      op === "contains" || op === "not_contains" ? "contains" : "is";

    if (key in PAGEVIEW_FILTERS) {
      const param = `flt_${key}`;
      queryParams[param] = value;
      pageRestriction += eventsRestriction(
        `event_type = 'pageview' AND ${predicate(PAGEVIEW_FILTERS[key as keyof typeof PAGEVIEW_FILTERS], positiveOp, param)}`,
        isNegative(op),
        time,
      );
      continue;
    }

    if (key === "event") {
      queryParams.flt_event = value;
      pageRestriction += eventsRestriction(
        `event_type = 'event' AND ${predicate("event_name", positiveOp, "flt_event")}`,
        isNegative(op),
        time,
      );
      continue;
    }

    if (isOutboundKey(key)) {
      const { expr, kind: eventKind } = LINK_FILTERS[key];
      const param = `flt_${key}`;
      const eventParam = `flt_${eventKind}_event`;
      queryParams[param] = value;
      queryParams[eventParam] = LINK_EVENT_NAMES[eventKind];
      pageRestriction += eventsRestriction(
        `event_type = 'event' AND event_name = {${eventParam}:String} AND ${predicate(expr, positiveOp, param)}`,
        isNegative(op),
        time,
      );
      continue;
    }

    const spec: FilterSpec | undefined = SESSION_FILTERS[key as SessionFilterKey];
    if (!spec) continue;

    const param = `flt_${key}`;
    // An exact version label from before the major.minor rule still finds its row.
    queryParams[param] =
      VERSION_FILTER_KEYS.has(key) && (op === "is" || op === "is_not") ? shortVersionLabel(value) : value;
    for (const column of spec.columns) columns.add(column);
    clauses.push(predicate(spec.expr, op, param));
  }

  return { columns: [...columns], clauses, pageRestriction };
};

/**
 * For events-table queries (goals, custom events): "" or an
 * `AND session_id IN (...)` clause keeping only events whose session matches
 * every filter. Sessions are deduplicated inside the subquery, so a stale
 * ReplacingMergeTree row can neither admit nor exclude a session wrongly.
 */
export const buildEventsSessionRestriction = (
  filters: AnalyticsFilters | undefined,
  queryParams: Record<string, unknown>,
  time: TimeExprs = UNIX_TIME_EXPRS,
  /**
   * A subquery of session ids to admit besides the ones that overlap the
   * window. Revenue passes the sessions its payments point at: a renewal in
   * this window is credited to a visit from months ago, and a filter must
   * still be able to match that visit.
   */
  alsoSessions?: string,
): string => {
  const built = buildSessionFilters(filters, queryParams, time);
  if (!built.clauses.length && !built.pageRestriction) return "";

  const dedupColumns = built.columns
    .map((column) => `argMax(${column}, updated_at) AS ${column}`)
    .join(",\n              ");

  const where = built.clauses.length
    ? `WHERE ${built.clauses.join(" AND ")}`
    : "";

  return `
        AND session_id IN (
          SELECT session_id FROM (
            SELECT
              session_id${dedupColumns ? `,\n              ${dedupColumns}` : ""}
            FROM sessions
            WHERE website_id = {websiteId:String}
              AND ${alsoSessions ? "(" : ""}start_time < ${time.toExpr}
              AND end_time >= ${time.fromExpr}${alsoSessions ? ` OR session_id IN (${alsoSessions}))` : ""}${built.pageRestriction}
            GROUP BY session_id
          ) ${where}
        )`;
};

/**
 * Row-level predicates for a query over the link events themselves: "" or
 * `AND ...` clauses on the destination of each click, for the filters that
 * live on the given kind of event. The session restriction above answers
 * "sessions that clicked out to X"; this answers "the clicks to X", which is
 * what the report needs once a destination is filtered (the URLs of that
 * domain, the pages that link to that URL). A download filter on the
 * outbound report, or the reverse, stays a session restriction only. Values
 * are bound under the same `flt_` names, so a query may use both builders on
 * one parameter object.
 */
export const buildOutboundRowFilters = (
  filters: AnalyticsFilters | undefined,
  queryParams: Record<string, unknown>,
  kind: LinkEventKind = "outbound",
): string => {
  let clauses = "";
  for (const [key, condition] of Object.entries(filters ?? {})) {
    if (!condition || condition.value === "" || !isOutboundKey(key)) continue;
    const { expr, kind: eventKind } = LINK_FILTERS[key];
    if (eventKind !== kind) continue;
    const param = `flt_${key}`;
    queryParams[param] = condition.value;
    clauses += `\n        AND ${predicate(expr, condition.op, param)}`;
  }
  return clauses;
};
