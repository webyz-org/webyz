import { useMemo } from "react";
import { Line } from "react-chartjs-2";
import {
  CategoryScale,
  Chart as ChartJS,
  Filler,
  Legend,
  LineElement,
  LinearScale,
  PointElement,
  Tooltip,
  type ChartOptions,
  type TooltipItem,
} from "chart.js";

import { useTheme } from "../../../shared/lib/theme";
import { formatMs } from "../lib/format";
import type { UptimeSeriesPoint } from "../types";

ChartJS.register(LineElement, CategoryScale, LinearScale, PointElement, Tooltip, Filler, Legend);

/** Per theme, because chart.js cannot read CSS tokens. Same values as MainGraph and OutboundTrend. */
const PALETTES = {
  light: {
    line: "#4f75fe",
    fillTop: "rgba(79,117,254,0.25)",
    fillBottom: "rgba(79,117,254,0.02)",
    secondary: "#9aa4b8",
    grid: "rgba(45, 35, 35, 0.06)",
    ticks: "#8a7878",
  },
  dark: {
    line: "#7b95ff",
    fillTop: "rgba(123,149,255,0.22)",
    fillBottom: "rgba(123,149,255,0.02)",
    secondary: "#70707a",
    grid: "rgba(255, 255, 255, 0.07)",
    ticks: "#70707a",
  },
} as const;

const bucketLabel = (t: number, bucketSeconds: number, timezone: string) => {
  const date = new Date(t * 1000);
  const options: Intl.DateTimeFormatOptions =
    bucketSeconds >= 86_400
      ? { day: "numeric", month: "short" }
      : bucketSeconds >= 3_600
        ? { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }
        : { hour: "2-digit", minute: "2-digit" };
  return date.toLocaleString(undefined, { ...options, timeZone: timezone });
};

/**
 * Average and 95th percentile response time per bucket, in the site's
 * timezone. A bucket where every check failed has no response time and
 * leaves a gap in the line, which is the honest picture of an outage.
 */
export default function ResponseChart({
  series,
  bucketSeconds,
  timezone,
  isLoading,
}: {
  series: UptimeSeriesPoint[];
  bucketSeconds: number;
  timezone: string;
  isLoading: boolean;
}) {
  const palette = PALETTES[useTheme()];

  const data = useMemo(
    () => ({
      labels: series.map((p) => bucketLabel(p.t, bucketSeconds, timezone)),
      datasets: [
        {
          label: "Average",
          data: series.map((p) => p.avgMs),
          borderColor: palette.line,
          borderWidth: 2,
          pointRadius: 0,
          pointHoverRadius: 4,
          tension: 0.3,
          fill: true,
          backgroundColor: (context: { chart: { ctx: CanvasRenderingContext2D } }) => {
            const gradient = context.chart.ctx.createLinearGradient(0, 0, 0, 240);
            gradient.addColorStop(0, palette.fillTop);
            gradient.addColorStop(1, palette.fillBottom);
            return gradient;
          },
        },
        {
          label: "95th percentile",
          data: series.map((p) => p.p95Ms),
          borderColor: palette.secondary,
          borderDash: [4, 4],
          borderWidth: 1.5,
          pointRadius: 0,
          pointHoverRadius: 4,
          tension: 0.3,
          fill: false,
        },
      ],
    }),
    [series, bucketSeconds, timezone, palette],
  );

  const options = useMemo<ChartOptions<"line">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index" as const, intersect: false },
      plugins: {
        legend: {
          display: true,
          position: "top",
          align: "end",
          labels: { boxWidth: 10, usePointStyle: true, color: palette.ticks },
        },
        tooltip: {
          callbacks: {
            label: (item: TooltipItem<"line">) => ` ${item.dataset.label}: ${formatMs(item.parsed.y)}`,
          },
        },
      },
      scales: {
        y: {
          beginAtZero: true,
          border: { display: false },
          grid: { color: palette.grid },
          ticks: { color: palette.ticks, callback: (value) => formatMs(Number(value)) },
        },
        x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkipPadding: 28, color: palette.ticks } },
      },
    }),
    [palette],
  );

  if (isLoading && !series.length) {
    return <div className="h-64 animate-pulse rounded-lg bg-black/[0.04] dark:bg-white/[0.06]" />;
  }
  if (!series.length) {
    return (
      <div className="flex h-64 items-center justify-center text-sm text-text-muted">
        No checks in this period yet.
      </div>
    );
  }

  return (
    <div className="h-64">
      <Line data={data} options={options} />
    </div>
  );
}
