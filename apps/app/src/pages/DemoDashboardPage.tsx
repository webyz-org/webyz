import OverviewSurface from "../features/dashboard/components/OverviewSurface";
import ContentsCard from "../features/dashboard/components/ContentsCard";
import TechnologyCard from "../features/dashboard/components/TechnologyCard";
import AcquisitionCard from "../features/dashboard/components/AcquisitionCard";
import GeographyCard from "../features/dashboard/components/GeographyCard";
import ConversionCard from "../features/dashboard/components/ConversionCard";
import OutboundLinksCard from "../features/dashboard/components/OutboundLinksCard";
import PeriodPicker from "../features/dashboard/components/PeriodPicker";
import RealtimeBadge from "../features/dashboard/components/RealtimeBadge";
import FilterBar from "../features/dashboard/components/FilterBar";
import FilterButton from "../features/dashboard/components/FilterButton";
import { useFilters } from "../features/dashboard/filters";
import { useSiteScope } from "../features/websites/hooks/useSiteScope";
import { periodQuery, usePeriod } from "../shared/hooks/usePeriod";

const CONTAINER = "mx-auto max-w-[1280px] px-4 md:px-6";

/**
 * The demo's Overview: the owner dashboard's cards over the demo site, minus
 * what belongs to an account (export, segments management, site settings,
 * the plan notices). The layout shows the "not available" state, so this
 * only renders once the site has resolved.
 */
export default function DemoDashboardPage() {
  const { site, isLoading, base } = useSiteScope();
  const { period, from, to, setPeriod } = usePeriod();
  const { wire: filters } = useFilters();

  if (isLoading || !site) {
    return (
      <div className={CONTAINER + " py-8"}>
        <div className="h-7 w-40 animate-pulse rounded bg-black/[0.06] dark:bg-white/10" />
        <div className="mt-6 h-[520px] animate-pulse rounded-2xl bg-black/[0.04] dark:bg-white/[0.06]" />
      </div>
    );
  }

  const scope = { siteId: site.id, period, from, to, filters, currency: site.currency };
  const query = periodQuery(period, from, to);

  return (
    <div className={CONTAINER + " pb-12"}>
      <div className="flex flex-wrap items-start justify-between gap-4 pb-6 pt-8">
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-semibold leading-tight tracking-tight text-text-primary">{site.name}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[13px] text-text-secondary">
            <span className="truncate">{site.domain}</span>
            <span className="text-text-muted" aria-hidden>
              ·
            </span>
            <RealtimeBadge siteId={site.id} />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <FilterButton />
          <PeriodPicker value={period} from={from} to={to} onChange={setPeriod} />
        </div>
      </div>

      <FilterBar />

      <OverviewSurface scope={scope} detailsHref={`${base}/pages?${query}`} />

      <div className="mt-6 grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <ContentsCard scope={scope} />
        <AcquisitionCard scope={scope} />
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <TechnologyCard scope={scope} />
        <GeographyCard scope={scope} />
        <ConversionCard scope={scope} />
        <OutboundLinksCard scope={scope} detailsHref={`${base}/outbound?${query}`} />
      </div>
    </div>
  );
}
