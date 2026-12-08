/**
 * The live demo: one fictional site ("Larkspur", a team planning tool that
 * does not exist) whose traffic is generated, stored in the real tables and
 * read through the real API. Everything the demo shows is written here or
 * derived from it in generator.ts.
 */

/** The fixed share slug. Real share slugs are 22 random characters, so no customer site can carry it. */
export const DEMO_SLUG = "demo";
export const DEMO_DOMAIN = "larkspur.example";
export const DEMO_NAME = "Larkspur";
/** `.invalid` never resolves (RFC 2606), so nothing can be delivered to or signed in as the owner. */
export const DEMO_OWNER_EMAIL = "demo-site@webyz.invalid";
export const DEMO_OWNER_NAME = "Webyz demo";
export const DEMO_PLAN_CODE = "business";

/** History written the first time the job runs. */
export const DEMO_BACKFILL_DAYS = 180;
/** At most this much history per job run, so one run stays well inside a minute. */
export const DEMO_MAX_DAYS_PER_RUN = 12;

/** Whether a site row is the demo site. The slug is only ever written by ensureDemoSite. */
export const isDemoSite = (site: { isPublic: boolean; publicSlug?: string | null }) =>
  site.isPublic && site.publicSlug === DEMO_SLUG;

export type Weighted<T> = [T, number][];

export const EXIT = "(exit)";

export const PAGES: Record<string, string> = {
  "/": "Larkspur - plan work your team will actually finish",
  "/pricing": "Pricing - Larkspur",
  "/features": "Features - Larkspur",
  "/features/roadmaps": "Roadmaps - Larkspur",
  "/features/time-tracking": "Time tracking - Larkspur",
  "/integrations": "Integrations - Larkspur",
  "/customers": "Customers - Larkspur",
  "/signup": "Create your workspace - Larkspur",
  "/login": "Log in - Larkspur",
  "/about": "About - Larkspur",
  "/contact": "Contact - Larkspur",
  "/changelog": "Changelog - Larkspur",
  "/compare/spreadsheets": "Larkspur vs spreadsheets",
  "/resources/sprint-template": "Free sprint planning template - Larkspur",
  "/docs": "Documentation - Larkspur",
  "/docs/getting-started": "Getting started - Larkspur docs",
  "/docs/import-from-csv": "Import from CSV - Larkspur docs",
  "/docs/api": "API reference - Larkspur docs",
  "/docs/keyboard-shortcuts": "Keyboard shortcuts - Larkspur docs",
  "/blog": "Blog - Larkspur",
  "/blog/why-estimates-fail": "Why estimates fail - Larkspur blog",
  "/blog/how-we-run-planning": "How we run planning - Larkspur blog",
  "/blog/async-standups": "Async standups that work - Larkspur blog",
  "/blog/launch-week": "Launch week - Larkspur blog",
};

const BLOG_POSTS = Object.keys(PAGES).filter((p) => p.startsWith("/blog/"));

/** Where a visitor goes from each page. A first step of EXIT is a bounce. */
const NEXT: Record<string, Weighted<string>> = {
  "/": [["/pricing", 24], ["/features", 20], ["/signup", 9], ["/customers", 6], ["/docs", 5], ["/blog", 4], ["/integrations", 5], [EXIT, 27]],
  "/pricing": [["/signup", 24], ["/features", 11], ["/", 8], ["/customers", 6], ["/contact", 4], [EXIT, 47]],
  "/features": [["/pricing", 26], ["/features/roadmaps", 15], ["/features/time-tracking", 11], ["/signup", 8], ["/integrations", 8], [EXIT, 32]],
  "/signup": [["/docs/getting-started", 20], ["/login", 5], ["/pricing", 5], [EXIT, 70]],
  "/login": [["/", 6], ["/signup", 4], [EXIT, 90]],
  "/customers": [["/pricing", 30], ["/signup", 12], ["/features", 12], [EXIT, 46]],
  "/compare/spreadsheets": [["/pricing", 28], ["/features", 20], ["/signup", 10], [EXIT, 42]],
  "/resources/sprint-template": [["/features/roadmaps", 14], ["/signup", 10], ["/blog", 6], [EXIT, 70]],
  "/blog": [...BLOG_POSTS.map((p): [string, number] => [p, 16]), ["/", 8], [EXIT, 28]],
};
const NEXT_BLOG: Weighted<string> = [["/blog", 10], ["/", 10], ["/pricing", 7], ["/features", 7], ["/resources/sprint-template", 5], [EXIT, 61]];
const NEXT_DOCS: Weighted<string> = [["/docs", 14], ["/docs/getting-started", 12], ["/docs/api", 8], ["/docs/keyboard-shortcuts", 6], ["/pricing", 4], [EXIT, 56]];
const NEXT_OTHER: Weighted<string> = [["/", 16], ["/pricing", 14], ["/features", 12], ["/signup", 5], [EXIT, 53]];

export const nextPages = (path: string): Weighted<string> =>
  NEXT[path] ?? (path.startsWith("/blog/") ? NEXT_BLOG : path.startsWith("/docs") ? NEXT_DOCS : NEXT_OTHER);

const LANDING_SEARCH: Weighted<string> = [
  ["/", 30], ["/blog/why-estimates-fail", 12], ["/blog/async-standups", 9], ["/blog/how-we-run-planning", 7],
  ["/compare/spreadsheets", 9], ["/pricing", 8], ["/docs/getting-started", 6], ["/docs/import-from-csv", 5],
  ["/resources/sprint-template", 8], ["/features/roadmaps", 6],
];
const LANDING_DIRECT: Weighted<string> = [["/", 46], ["/login", 22], ["/pricing", 10], ["/docs", 8], ["/changelog", 6], ["/docs/api", 8]];
const LANDING_SOCIAL: Weighted<string> = [
  ["/blog/why-estimates-fail", 30], ["/blog/async-standups", 22], ["/blog/how-we-run-planning", 16], ["/", 22], ["/changelog", 10],
];
const LANDING_AI: Weighted<string> = [["/compare/spreadsheets", 30], ["/", 24], ["/pricing", 18], ["/docs/getting-started", 14], ["/features", 14]];
const LANDING_ADS: Weighted<string> = [["/", 55], ["/features", 25], ["/pricing", 20]];
const LANDING_EMAIL: Weighted<string> = [["/blog/how-we-run-planning", 34], ["/changelog", 30], ["/blog/async-standups", 20], ["/", 16]];
const LANDING_LAUNCH: Weighted<string> = [["/blog/launch-week", 70], ["/", 30]];

export type Source = {
  referrer: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  landing: Weighted<string>;
};

export const SOURCES: Weighted<Source> = [
  [{ referrer: "google.com", landing: LANDING_SEARCH }, 30],
  [{ referrer: "", landing: LANDING_DIRECT }, 22],
  [{ referrer: "bing.com", landing: LANDING_SEARCH }, 3],
  [{ referrer: "duckduckgo.com", landing: LANDING_SEARCH }, 3],
  [{ referrer: "chatgpt.com", utmSource: "chatgpt.com", landing: LANDING_AI }, 5],
  [{ referrer: "perplexity.ai", landing: LANDING_AI }, 2],
  [{ referrer: "t.co", landing: LANDING_SOCIAL }, 5],
  [{ referrer: "reddit.com", landing: LANDING_SOCIAL }, 4],
  [{ referrer: "news.ycombinator.com", landing: LANDING_SOCIAL }, 3],
  [{ referrer: "linkedin.com", landing: LANDING_SOCIAL }, 3],
  [{ referrer: "youtube.com", landing: [["/", 60], ["/features", 40]] }, 2],
  [{ referrer: "github.com", landing: [["/docs/api", 50], ["/", 30], ["/integrations", 20]] }, 3],
  [{ referrer: "producthunt.com", landing: [["/", 80], ["/pricing", 20]] }, 2],
  [{ referrer: "", utmSource: "newsletter", utmMedium: "email", utmCampaign: "weekly-digest", landing: LANDING_EMAIL }, 5],
  [{ referrer: "google.com", utmSource: "google", utmMedium: "cpc", utmCampaign: "planning-software", landing: LANDING_ADS }, 5],
  [{ referrer: "google.com", utmSource: "google", utmMedium: "cpc", utmCampaign: "brand", landing: LANDING_ADS }, 3],
];

/** Where the extra visitors of a spike day come from: one post catching on somewhere. */
export const SPIKE_SOURCES: Source[] = [
  { referrer: "news.ycombinator.com", landing: [["/blog/why-estimates-fail", 85], ["/", 15]] },
  { referrer: "producthunt.com", landing: LANDING_LAUNCH },
  { referrer: "reddit.com", landing: [["/blog/async-standups", 85], ["/", 15]] },
];

export const DEVICES: Weighted<string> = [["desktop", 61], ["mobile", 34], ["tablet", 5]];

export const BROWSERS_BY_DEVICE: Record<string, Weighted<{ family: string; version: string }>> = {
  desktop: [
    [{ family: "Chrome", version: "142.0.0.0" }, 44], [{ family: "Chrome", version: "141.0.0.0" }, 12],
    [{ family: "Safari", version: "19.1" }, 17], [{ family: "Firefox", version: "145.0" }, 12],
    [{ family: "Microsoft Edge", version: "142.0.0.0" }, 12], [{ family: "Opera", version: "124.0.0.0" }, 3],
  ],
  mobile: [
    [{ family: "Mobile Safari", version: "19.1" }, 46], [{ family: "Chrome", version: "142.0.0.0" }, 44],
    [{ family: "Samsung Internet", version: "29.0" }, 7], [{ family: "Firefox", version: "145.0" }, 3],
  ],
  tablet: [[{ family: "Mobile Safari", version: "19.1" }, 75], [{ family: "Chrome", version: "142.0.0.0" }, 25]],
};

export const OS_BY_DEVICE: Record<string, Weighted<{ family: string; version: string }>> = {
  desktop: [
    [{ family: "Windows", version: "11" }, 45], [{ family: "macOS", version: "15.6" }, 41], [{ family: "Linux", version: "" }, 11],
    [{ family: "Chrome OS", version: "" }, 3],
  ],
  mobile: [[{ family: "iOS", version: "19.1" }, 49], [{ family: "Android", version: "16" }, 51]],
  tablet: [[{ family: "iOS", version: "19.1" }, 78], [{ family: "Android", version: "15" }, 22]],
};

export const SCREENS_BY_DEVICE: Record<string, Weighted<string>> = {
  desktop: [["1920x1080", 38], ["2560x1440", 18], ["1512x982", 16], ["1440x900", 14], ["1366x768", 14]],
  mobile: [["390x844", 34], ["393x852", 22], ["412x915", 26], ["360x800", 18]],
  tablet: [["820x1180", 60], ["1024x1366", 40]],
};

export type Geo = { country: string; region: string; city: string; language: string };

export const GEO: Weighted<Geo> = [
  [{ country: "US", region: "California", city: "San Francisco", language: "en-US" }, 9],
  [{ country: "US", region: "New York", city: "New York", language: "en-US" }, 8],
  [{ country: "US", region: "Texas", city: "Austin", language: "en-US" }, 5],
  [{ country: "US", region: "Washington", city: "Seattle", language: "en-US" }, 4],
  [{ country: "US", region: "Illinois", city: "Chicago", language: "en-US" }, 4],
  [{ country: "GB", region: "England", city: "London", language: "en-GB" }, 8],
  [{ country: "GB", region: "England", city: "Manchester", language: "en-GB" }, 2],
  [{ country: "DE", region: "Berlin", city: "Berlin", language: "de-DE" }, 5],
  [{ country: "DE", region: "Bavaria", city: "Munich", language: "de-DE" }, 3],
  [{ country: "IN", region: "Karnataka", city: "Bengaluru", language: "en-IN" }, 6],
  [{ country: "IN", region: "Maharashtra", city: "Mumbai", language: "en-IN" }, 4],
  [{ country: "CA", region: "Ontario", city: "Toronto", language: "en-CA" }, 5],
  [{ country: "FR", region: "Île-de-France", city: "Paris", language: "fr-FR" }, 5],
  [{ country: "NL", region: "North Holland", city: "Amsterdam", language: "nl-NL" }, 4],
  [{ country: "AU", region: "New South Wales", city: "Sydney", language: "en-AU" }, 4],
  [{ country: "BR", region: "São Paulo", city: "São Paulo", language: "pt-BR" }, 4],
  [{ country: "ES", region: "Madrid", city: "Madrid", language: "es-ES" }, 3],
  [{ country: "SE", region: "Stockholm County", city: "Stockholm", language: "sv-SE" }, 2],
  [{ country: "JP", region: "Tokyo", city: "Tokyo", language: "ja-JP" }, 3],
  [{ country: "SG", region: "", city: "Singapore", language: "en-SG" }, 2],
  [{ country: "PL", region: "Mazovia", city: "Warsaw", language: "pl-PL" }, 2],
  [{ country: "IE", region: "Leinster", city: "Dublin", language: "en-IE" }, 2],
  [{ country: "MX", region: "Mexico City", city: "Mexico City", language: "es-MX" }, 2],
  [{ country: "ZA", region: "Gauteng", city: "Johannesburg", language: "en-ZA" }, 1],
];

/** Links a reader can leave through, by the kind of page they are on. */
export const OUTBOUND_LINKS: Weighted<{ href: string; text: string }> = [
  [{ href: "https://github.com/larkspur-example/cli", text: "Larkspur CLI on GitHub" }, 26],
  [{ href: "https://status.larkspur.example", text: "System status" }, 8],
  [{ href: "https://www.youtube.com/watch?v=larkspur-tour", text: "Watch the 3 minute tour" }, 18],
  [{ href: "https://en.wikipedia.org/wiki/Planning_fallacy", text: "planning fallacy" }, 16],
  [{ href: "https://slack.com/apps", text: "Slack app directory" }, 12],
  [{ href: "https://x.com/larkspur_example", text: "Follow us on X" }, 10],
  [{ href: "https://www.linkedin.com/company/larkspur-example", text: "LinkedIn" }, 10],
];

export const DOWNLOADS: Weighted<string> = [
  [`https://${DEMO_DOMAIN}/files/sprint-planning-template.xlsx`, 60],
  [`https://${DEMO_DOMAIN}/files/sprint-planning-template.pdf`, 40],
];

/**
 * Revenue: some signups subscribe at once, which gives the demo a Revenue
 * tile, a paid goal and money per source. Larkspur's made-up monthly prices
 * in USD (a yearly plan costs ten months) and the share of each plan's
 * signups that pay.
 */
export const DEMO_CURRENCY = "USD";
export const PURCHASE_EVENT_NAME = "Subscription";
export const PLAN_PRICES: Record<string, number> = { solo: 12, team: 49, company: 199 };
export const PAID_SHARE: Record<string, number> = { solo: 0.45, team: 0.3, company: 0.18 };

export const GOALS: { name: string; eventName?: string; pagePath?: string }[] = [
  { name: "Signup", eventName: "Signup" },
  { name: "Paid subscription", eventName: PURCHASE_EVENT_NAME },
  { name: "Visit pricing", pagePath: "/pricing" },
  { name: "Template download", eventName: "File Download" },
  { name: "Watched the tour", eventName: "Tour Video: Play" },
];

export const FUNNELS: { name: string; steps: { label: string; eventName?: string; pagePath?: string }[] }[] = [
  {
    name: "Homepage to signup",
    steps: [
      { label: "Homepage", pagePath: "/" },
      { label: "Pricing", pagePath: "/pricing" },
      { label: "Signup page", pagePath: "/signup" },
      { label: "Signed up", eventName: "Signup" },
    ],
  },
  {
    name: "Blog reader to signup",
    steps: [
      { label: "Read the estimates post", pagePath: "/blog/why-estimates-fail" },
      { label: "Pricing", pagePath: "/pricing" },
      { label: "Signed up", eventName: "Signup" },
    ],
  },
];
