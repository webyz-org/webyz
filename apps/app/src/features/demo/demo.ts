import { useLocation } from "react-router";

/**
 * The live demo: the dashboard's own pages mounted at /demo over one public
 * site with generated traffic, for visitors who are not signed in. The site
 * is served by the API's fixed share slug below (core/demo in the API).
 */
export const DEMO_BASE = "/demo";
export const DEMO_SLUG = "demo";

export const isDemoPath = (pathname: string) => pathname === DEMO_BASE || pathname.startsWith(DEMO_BASE + "/");

/** True on the demo's routes. Account-scoped requests are skipped there: there is no account. */
export const useIsDemo = () => isDemoPath(useLocation().pathname);
