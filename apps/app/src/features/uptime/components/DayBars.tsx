import { formatUptime } from "../lib/format";
import type { UptimeDay } from "../types";

const tone = (day: UptimeDay) => {
  if (!day.checks) return "bg-black/[0.07] dark:bg-white/[0.09]";
  if (day.down > 0) return day.uptime !== null && day.uptime < 99 ? "bg-danger" : "bg-warning";
  return "bg-success";
};

const describe = (day: UptimeDay) => {
  const date = new Date(`${day.day}T00:00:00Z`).toLocaleDateString(undefined, {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  if (!day.checks) return `${date}: no checks`;
  const failed = day.down ? `, ${day.down} failed check${day.down === 1 ? "" : "s"}` : "";
  return `${date}: ${formatUptime(day.uptime)} up${failed}`;
};

/**
 * One bar per day, oldest on the left. Green is a clean day, amber a day with
 * failed checks that still held 99%, red anything worse, grey a day with no
 * checks (before the monitor existed, or while it was paused).
 */
export default function DayBars({ days }: { days: UptimeDay[] }) {
  return (
    <div>
      <div className="flex h-9 items-stretch gap-[2px]" role="img" aria-label={`Uptime for the last ${days.length} days`}>
        {days.map((day) => (
          <div key={day.day} title={describe(day)} className={`min-w-0 flex-1 rounded-[2px] ${tone(day)}`} />
        ))}
      </div>
      <div className="mt-1.5 flex justify-between text-[11px] text-text-muted">
        <span>{days.length} days ago</span>
        <span>Today</span>
      </div>
    </div>
  );
}
