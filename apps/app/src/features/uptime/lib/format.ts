import type { MonitorListItem } from "../types";

export const formatInterval = (seconds: number): string => {
  if (seconds < 3_600) {
    const minutes = Math.round(seconds / 60);
    return minutes === 1 ? "Every minute" : `Every ${minutes} minutes`;
  }
  if (seconds < 86_400) {
    const hours = Math.round(seconds / 3_600);
    return hours === 1 ? "Every hour" : `Every ${hours} hours`;
  }
  return "Once a day";
};

export const formatMs = (ms: number | null | undefined): string => {
  if (ms === null || ms === undefined) return "-";
  return ms >= 1_000 ? `${(ms / 1_000).toFixed(2)} s` : `${Math.round(ms)} ms`;
};

/** Two decimals only when they say something: 100%, 99.9%, 99.93%. */
export const formatUptime = (value: number | null | undefined): string => {
  if (value === null || value === undefined) return "-";
  return `${Number(value.toFixed(2))}%`;
};

export const formatSpan = (ms: number): string => {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest ? `${hours} h ${rest} min` : `${hours} h`;
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours ? `${days} d ${restHours} h` : `${days} d`;
};

export type Health = "up" | "degraded" | "down" | "pending" | "paused" | "over_limit";

/** The one state a monitor shows, in priority order. */
export const monitorHealth = (m: Pick<MonitorListItem, "paused" | "status" | "lastResult"> & { overLimit?: boolean }): Health => {
  if (m.overLimit) return "over_limit";
  if (m.paused) return "paused";
  if (m.status === "DOWN") return "down";
  if (m.status === "PENDING") return "pending";
  return m.lastResult === "degraded" ? "degraded" : "up";
};

export const HEALTH_LABEL: Record<Health, string> = {
  up: "Up",
  degraded: "Slow",
  down: "Down",
  pending: "Checking",
  paused: "Paused",
  over_limit: "Not checked",
};

/** Status colours: success / warning / danger are the status tokens, never the trend ones. */
export const HEALTH_DOT: Record<Health, string> = {
  up: "bg-success",
  degraded: "bg-warning",
  down: "bg-danger",
  pending: "bg-text-muted/50",
  paused: "bg-text-muted/50",
  over_limit: "bg-text-muted/50",
};

export const HEALTH_TEXT: Record<Health, string> = {
  up: "text-success",
  degraded: "text-warning",
  down: "text-danger",
  pending: "text-text-muted",
  paused: "text-text-muted",
  over_limit: "text-text-muted",
};
