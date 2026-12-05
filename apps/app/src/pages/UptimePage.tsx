import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { Pause, Pencil, Play, Plus, Trash2 } from "lucide-react";

import { useAuth } from "../features/auth/hooks/useAuth";
import DayBars from "../features/uptime/components/DayBars";
import MonitorForm from "../features/uptime/components/MonitorForm";
import ResponseChart from "../features/uptime/components/ResponseChart";
import { useMonitorDetail, useMonitorMutations, useMonitors } from "../features/uptime/hooks/useUptime";
import {
  HEALTH_DOT,
  HEALTH_LABEL,
  HEALTH_TEXT,
  formatInterval,
  formatMs,
  formatSpan,
  formatUptime,
  monitorHealth,
} from "../features/uptime/lib/format";
import type { Monitor, MonitorListItem, UptimeIncident, UptimeRange } from "../features/uptime/types";
import { useSiteByDomain } from "../features/websites/hooks/useWebsite";
import type { Website } from "../features/websites/types";
import PageHeader from "../shared/components/PageHeader";
import StatGrid from "../shared/components/StatGrid";
import { Button } from "../shared/components/ui/button";
import { formatCount } from "../shared/lib/format";

const CONTAINER = "mx-auto max-w-[1280px] px-4 md:px-6";
const RANGES: { value: UptimeRange; label: string }[] = [
  { value: "24h", label: "24 hours" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
];
const isRange = (value: string | null): value is UptimeRange => RANGES.some((r) => r.value === value);

const Section = ({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) => (
  <section className="rounded-xl border border-border bg-surface p-4">
    <div className="flex items-center justify-between gap-3">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-text-muted">{title}</h2>
      {aside}
    </div>
    <div className="mt-3">{children}</div>
  </section>
);

const StatusDot = ({ monitor }: { monitor: Pick<MonitorListItem, "paused" | "status" | "lastResult"> & { overLimit?: boolean } }) => {
  const health = monitorHealth(monitor);
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${HEALTH_TEXT[health]}`}>
      <span className={`size-2 rounded-full ${HEALTH_DOT[health]}`} />
      {HEALTH_LABEL[health]}
    </span>
  );
};

const when = (iso: string, timezone: string) =>
  new Date(iso).toLocaleString(undefined, {
    timeZone: timezone,
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

function Incidents({
  incidents,
  timezone,
  asOf,
}: {
  incidents: UptimeIncident[];
  timezone: string;
  /** When the data was fetched: the end of an ongoing incident, for its duration so far. */
  asOf: number;
}) {
  if (!incidents.length) {
    return <p className="py-6 text-center text-sm text-text-muted">No incidents. Nothing has gone down since this monitor was added.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-text-muted">
            <th className="pb-2 font-medium">Started</th>
            <th className="pb-2 font-medium">Duration</th>
            <th className="pb-2 font-medium">What the check saw</th>
          </tr>
        </thead>
        <tbody>
          {incidents.map((incident) => {
            const end = incident.resolvedAt ? new Date(incident.resolvedAt).getTime() : asOf;
            return (
              <tr key={incident.id} className="border-t border-border">
                <td className="whitespace-nowrap py-2 pr-4">{when(incident.startedAt, timezone)}</td>
                <td className="whitespace-nowrap py-2 pr-4">
                  {formatSpan(end - new Date(incident.startedAt).getTime())}
                  {!incident.resolvedAt && <span className="ml-2 text-xs font-medium text-danger">ongoing</span>}
                </td>
                <td className="py-2 text-text-secondary">{incident.cause}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function MonitorDetail({
  site,
  item,
  range,
  canManage,
  onEdit,
}: {
  site: Website;
  item: MonitorListItem;
  range: UptimeRange;
  canManage: boolean;
  onEdit: (monitor: Monitor) => void;
}) {
  const detail = useMonitorDetail(site.id, item.id, range);
  const { update, remove } = useMonitorMutations(site.id);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const d = detail.data;
  const rangeLabel = RANGES.find((r) => r.value === range)!.label;
  const busy = update.isPending || remove.isPending;

  const cells = [
    { label: `Uptime, ${rangeLabel}`, value: formatUptime(d?.summary.uptime) },
    { label: "Average response", value: formatMs(d?.summary.avgMs) },
    { label: "95th percentile", value: formatMs(d?.summary.p95Ms) },
    { label: "Incidents", value: formatCount(d?.summary.incidents ?? 0) },
    { label: "Checks", value: formatCount(d?.summary.checks ?? 0) },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-border bg-surface p-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="truncate text-base font-semibold">{item.name}</h2>
            <StatusDot monitor={item} />
          </div>
          <a
            href={item.url}
            target="_blank"
            rel="noreferrer noopener"
            className="mt-0.5 block truncate text-sm text-text-muted hover:underline"
          >
            {item.url}
          </a>
          <p className="mt-2 text-xs text-text-muted">
            {item.method} · {formatInterval(item.effectiveIntervalSeconds).toLowerCase()}
            {item.effectiveIntervalSeconds !== item.intervalSeconds && " (your plan's fastest)"}
            {item.lastCheckedAt && ` · last checked ${when(item.lastCheckedAt, site.timezone)}`}
            {item.lastCheckedAt && item.lastResult !== "down" && item.lastResponseMs !== null && `, ${formatMs(item.lastResponseMs)}`}
            {item.lastResult === "down" && item.lastError && `, ${item.lastError}`}
            {item.recipients.length === 0 && " · no email alerts"}
          </p>
          {item.overLimit && (
            <p className="mt-2 text-xs text-warning">
              Not being checked: your plan allows fewer monitors than you have.{" "}
              <Link to="/settings/billing" className="underline">
                Upgrade
              </Link>{" "}
              or delete one.
            </p>
          )}
        </div>

        {canManage && (
          <div className="flex flex-wrap items-center gap-2">
            {confirmingDelete ? (
              <>
                <span className="text-xs text-text-muted">Delete this monitor and its history?</span>
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={busy}
                  onClick={() => remove.mutate(item.id, { onSuccess: () => setConfirmingDelete(false) })}
                >
                  {remove.isPending ? "Deleting..." : "Delete"}
                </Button>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirmingDelete(false)}>
                  Keep
                </Button>
              </>
            ) : (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => update.mutate({ monitorId: item.id, data: { paused: !item.paused } })}
                >
                  {item.paused ? <Play /> : <Pause />}
                  {item.paused ? "Resume" : "Pause"}
                </Button>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => onEdit(item)}>
                  <Pencil />
                  Edit
                </Button>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirmingDelete(true)} aria-label="Delete monitor">
                  <Trash2 />
                </Button>
              </>
            )}
          </div>
        )}
      </div>

      <StatGrid cells={cells} isLoading={detail.isLoading} />

      <Section title="Last 90 days">
        {d ? <DayBars days={d.days} /> : <div className="h-9 animate-pulse rounded bg-black/5 dark:bg-white/10" />}
      </Section>

      <Section title={`Response time, ${rangeLabel}`}>
        <ResponseChart
          series={d?.series ?? []}
          bucketSeconds={d?.bucketSeconds ?? 900}
          timezone={site.timezone}
          isLoading={detail.isLoading}
        />
      </Section>

      <Section title="Incidents">
        <Incidents incidents={d?.incidents ?? []} timezone={site.timezone} asOf={detail.dataUpdatedAt} />
      </Section>
    </div>
  );
}

/**
 * Uptime monitoring for a site: the monitors, and for the selected one its
 * uptime, response times, daily history and incidents. The selected monitor
 * and the range live in the URL (`?monitor=`, `?range=`) so a view is
 * linkable, which is also where the alert emails point.
 */
export default function UptimePage() {
  const { domain } = useParams<{ domain: string }>();
  const { site, isLoading: siteLoading, notFound } = useSiteByDomain(domain);
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const monitors = useMonitors(site?.id);
  /** `undefined` closed, `null` adding, a monitor editing. */
  const [editing, setEditing] = useState<Monitor | null | undefined>(undefined);

  if (siteLoading) {
    return (
      <div className={CONTAINER + " py-10"}>
        <div className="h-24 animate-pulse rounded-xl bg-black/5 dark:bg-white/10" />
      </div>
    );
  }

  if (notFound || !site) {
    return (
      <div className={CONTAINER + " py-16 text-center"}>
        <h1 className="text-lg font-semibold">Site not found</h1>
        <Link to="/sites" className="mt-3 inline-block text-sm text-primary hover:underline">
          Back to sites
        </Link>
      </div>
    );
  }

  const rangeParam = searchParams.get("range");
  const range: UptimeRange = isRange(rangeParam) ? rangeParam : "24h";
  const setParam = (key: string, value: string) =>
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set(key, value);
        return next;
      },
      { replace: true },
    );

  const list = monitors.data?.monitors ?? [];
  const allowance = monitors.data?.allowance;
  const selected = list.find((m) => m.id === searchParams.get("monitor")) ?? list[0];
  const canManage = site.role !== "viewer";
  const atLimit = Boolean(allowance && allowance.used >= allowance.limit);
  const down = list.filter((m) => monitorHealth(m) === "down").length;

  const addButton = canManage && allowance && (
    <Button size="sm" onClick={() => setEditing(null)} disabled={atLimit} title={atLimit ? "Your plan's monitors are all in use" : undefined}>
      <Plus />
      Add monitor
    </Button>
  );

  return (
    <div className={CONTAINER + " pb-12"}>
      <PageHeader
        siteName={site.name}
        title="Uptime"
        description={
          list.length
            ? down
              ? `${down} of ${list.length} monitor${list.length === 1 ? "" : "s"} down.`
              : "Checked from outside your site, on a schedule. You get an email when something stops answering."
            : "Know when your site stops answering, before your visitors tell you."
        }
        actions={
          <>
            {list.length > 0 && (
              <div className="flex overflow-hidden rounded-lg border border-border text-xs">
                {RANGES.map((r) => (
                  <button
                    key={r.value}
                    type="button"
                    onClick={() => setParam("range", r.value)}
                    aria-pressed={range === r.value}
                    className={
                      "px-2.5 py-1.5 font-medium transition-colors " +
                      (range === r.value
                        ? "bg-primary-soft text-brand-ink"
                        : "bg-surface text-text-secondary hover:bg-black/[0.03] dark:hover:bg-white/[0.05]")
                    }
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            )}
            {addButton}
          </>
        }
      />

      {monitors.isLoading ? (
        <div className="h-40 animate-pulse rounded-xl bg-black/5 dark:bg-white/10" />
      ) : monitors.isError ? (
        <div className="rounded-xl border border-border bg-surface p-8 text-center text-sm text-danger">
          {(monitors.error as { message?: string })?.message ?? "Could not load the monitors."}
        </div>
      ) : list.length === 0 ? (
        <div className="rounded-xl border border-border bg-surface px-6 py-14 text-center">
          <h2 className="text-base font-semibold">No monitors yet</h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-text-muted">
            Add the pages that matter: the home page, the checkout, the sign-up, an API health endpoint. Webyz
            requests each one on a schedule and emails you when it goes down and when it comes back.
          </p>
          {allowance && allowance.limit === 0 ? (
            <p className="mt-4 text-sm text-text-muted">
              Uptime monitoring is not included in the {allowance.planName} plan.{" "}
              <Link to="/settings/billing" className="text-primary hover:underline">
                See plans
              </Link>
            </p>
          ) : canManage ? (
            <div className="mt-5 flex justify-center">{addButton}</div>
          ) : (
            <p className="mt-4 text-sm text-text-muted">Ask the site's owner or an admin to add one.</p>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="overflow-hidden rounded-xl border border-border bg-surface">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-text-muted">
                    <th className="px-4 py-2.5 font-medium">Monitor</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 text-right font-medium">24 h</th>
                    <th className="px-4 py-2.5 text-right font-medium">30 d</th>
                    <th className="px-4 py-2.5 text-right font-medium">Response</th>
                    <th className="hidden px-4 py-2.5 text-right font-medium md:table-cell">Checked</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((m) => (
                    <tr
                      key={m.id}
                      onClick={() => setParam("monitor", m.id)}
                      aria-selected={selected?.id === m.id}
                      className={
                        "cursor-pointer border-t border-border transition-colors " +
                        (selected?.id === m.id ? "bg-primary-soft/60" : "hover:bg-black/[0.02] dark:hover:bg-white/[0.04]")
                      }
                    >
                      <td className="max-w-[320px] px-4 py-2.5">
                        <div className="truncate font-medium">{m.name}</div>
                        <div className="truncate text-xs text-text-muted">{m.url}</div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5">
                        <StatusDot monitor={m} />
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right tabular-nums">{formatUptime(m.uptime24h)}</td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right tabular-nums">{formatUptime(m.uptime30d)}</td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right tabular-nums">{formatMs(m.avgMs24h)}</td>
                      <td className="hidden whitespace-nowrap px-4 py-2.5 text-right text-xs text-text-muted md:table-cell">
                        {formatInterval(m.effectiveIntervalSeconds)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {allowance && (
              <div className="border-t border-border px-4 py-2 text-xs text-text-muted">
                {allowance.used} of {allowance.limit} monitor{allowance.limit === 1 ? "" : "s"} on the {allowance.planName}{" "}
                plan, across all your sites.
                {atLimit && (
                  <>
                    {" "}
                    <Link to="/settings/billing" className="text-primary hover:underline">
                      Upgrade for more
                    </Link>
                  </>
                )}
              </div>
            )}
          </div>

          {selected && (
            <MonitorDetail
              key={selected.id}
              site={site}
              item={selected}
              range={range}
              canManage={canManage}
              onEdit={setEditing}
            />
          )}
        </div>
      )}

      {editing !== undefined && allowance && (
        <MonitorForm
          siteId={site.id}
          monitor={editing}
          allowance={allowance}
          intervals={monitors.data?.options.intervals ?? []}
          defaultUrl={`https://${site.domain}/`}
          defaultRecipient={user?.email ?? ""}
          onClose={() => setEditing(undefined)}
        />
      )}
    </div>
  );
}
