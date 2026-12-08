import { useParams } from "react-router";

import { DEMO_BASE, DEMO_SLUG, useIsDemo } from "../../demo/demo";
import type { Website } from "../types";
import { useSharedWebsite, useSiteByDomain } from "./useWebsite";

/**
 * The site a site page is showing, and the path its links hang off.
 *
 * Under /sites/:domain that is one of the signed-in user's sites. Under /demo
 * it is the public demo site, read-only: `demo` is true, and a page hides
 * whatever would manage the site (settings links, exports, funnel editing).
 */
export const useSiteScope = () => {
  const demo = useIsDemo();
  const { domain } = useParams<{ domain: string }>();
  const owned = useSiteByDomain(demo ? undefined : domain, !demo);
  const shared = useSharedWebsite(demo ? DEMO_SLUG : undefined);

  if (!demo) {
    return { ...owned, demo: false as const, domain, base: owned.site ? `/sites/${owned.site.domain}` : "/sites" };
  }

  const data = shared.data;
  const site: Website | undefined = data && {
    id: data.id,
    name: data.name,
    domain: data.domain,
    timezone: data.timezone,
    userId: "",
    isBlocked: false,
    blockedAt: null,
    isActive: true,
    restrictionReason: null,
    isPublic: true,
    publicSlug: DEMO_SLUG,
    hasPassword: false,
    role: "viewer",
    currency: data.currency,
    revenuePublic: true,
    createdAt: "",
    updatedAt: "",
  };

  return {
    site,
    isLoading: shared.isLoading,
    isError: shared.isError,
    notFound: !shared.isLoading && !site,
    demo: true as const,
    domain: data?.domain,
    base: DEMO_BASE,
  };
};
