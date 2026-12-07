import { Link, Outlet, useLocation } from "react-router";

import { MARKETING_URL } from "../../config/env";
import { DEMO_BASE } from "../../features/demo/demo";
import { useSiteScope } from "../../features/websites/hooks/useSiteScope";
import ErrorBoundary from "../components/ErrorBoundary";
import ThemeToggle from "../components/ThemeToggle";

const NAV = [
  { name: "Overview", to: DEMO_BASE },
  { name: "Pages", to: `${DEMO_BASE}/pages` },
  { name: "Outbound", to: `${DEMO_BASE}/outbound` },
  { name: "Journeys", to: `${DEMO_BASE}/journeys` },
  { name: "Goals", to: `${DEMO_BASE}/conversions` },
];

/**
 * The live demo's shell: the app header's shape without an account behind it.
 * The same section tabs as a signed-in site (less the sections that need an
 * account: Realtime's visitor list, Search, Uptime, settings), a strip saying
 * plainly that the numbers are generated, and the way to a real account.
 */
export default function DemoLayout() {
  const location = useLocation();
  const { site, isLoading, notFound } = useSiteScope();
  // The period and filters carry across sections, as they do when the tabs
  // are clicked in the signed-in app's pages.
  const period = new URLSearchParams(location.search).get("period");
  const carry = period && period !== "custom" ? `?period=${period}` : "";

  const isActive = (to: string) =>
    to === DEMO_BASE ? location.pathname === DEMO_BASE : location.pathname === to || location.pathname.startsWith(to + "/");

  const tab = (item: (typeof NAV)[number], tall: boolean) => {
    const active = isActive(item.to);
    return (
      <Link
        key={item.name}
        to={item.to + carry}
        aria-current={active ? "page" : undefined}
        className={
          "relative flex shrink-0 items-center whitespace-nowrap rounded-md px-2.5 text-[13.5px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 " +
          (tall ? "h-16 " : "h-10 ") +
          (active ? "text-text-primary" : "text-text-secondary hover:text-text-primary") +
          " after:absolute after:inset-x-2.5 after:bottom-0 after:h-0.5 after:rounded-t-full " +
          (active ? "after:bg-brand" : "after:bg-transparent")
        }
      >
        {item.name}
      </Link>
    );
  };

  const home = MARKETING_URL || "/login";

  return (
    <div className="min-h-screen bg-bg">
      <header className="sticky top-0 z-40 border-b border-border bg-surface">
        <div className="mx-auto flex h-16 max-w-[1280px] items-center gap-3 px-4 md:px-6">
          <a
            href={home}
            className="flex shrink-0 items-center gap-2 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <img src="/logo.png" className="h-7 w-auto" alt="" />
            <span className="text-[17px] font-bold tracking-tight text-text-primary">webyz</span>
          </a>
          <span className="rounded bg-primary-soft px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-brand-ink">
            Live demo
          </span>

          <nav className="hidden min-w-0 flex-1 items-center justify-center gap-1 lg:flex" aria-label="Sections">
            {NAV.map((item) => tab(item, true))}
          </nav>

          <div className="ml-auto flex shrink-0 items-center gap-2">
            <ThemeToggle />
            <Link to="/login" className="hidden rounded-md px-2.5 py-1.5 text-[13.5px] font-medium text-text-secondary hover:text-text-primary sm:block">
              Log in
            </Link>
            <Link to="/signup" className="rounded-md bg-brand px-3 py-1.5 text-[13.5px] font-medium text-white hover:opacity-90">
              Start free trial
            </Link>
          </div>
        </div>

        <nav
          className="mx-auto flex max-w-[1280px] items-center gap-1 overflow-x-auto px-2 lg:hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          aria-label="Sections"
        >
          {NAV.map((item) => tab(item, false))}
        </nav>
      </header>

      <div className="border-b border-border bg-primary-soft/40">
        <p className="mx-auto max-w-[1280px] px-4 py-2 text-center text-[12.5px] text-text-secondary md:px-6">
          <span className="font-medium text-text-primary">You are viewing demo data.</span> {site?.name ?? "This site"} is a made-up
          product and its traffic is generated. Everything else is the real dashboard.{" "}
          <Link to="/signup" className="font-medium text-brand-ink hover:underline">
            Try it on your own site
          </Link>
        </p>
      </div>

      <main>
        <ErrorBoundary title="This page hit an error">
          {!isLoading && notFound ? (
            <div className="mx-auto max-w-lg px-4 py-24 text-center">
              <h1 className="text-lg font-semibold">The demo is not available right now</h1>
              <p className="mt-2 text-sm text-text-secondary">
                Start a trial instead: it takes a minute, and the dashboard fills with your own numbers.
              </p>
              <Link to="/signup" className="mt-6 inline-block rounded-md bg-brand px-4 py-2 text-sm font-medium text-white">
                Start free trial
              </Link>
            </div>
          ) : (
            <Outlet />
          )}
        </ErrorBoundary>
      </main>
    </div>
  );
}
