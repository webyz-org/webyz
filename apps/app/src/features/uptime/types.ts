export type MonitorStatus = "PENDING" | "UP" | "DOWN";
export type CheckResult = "up" | "degraded" | "down";
export type MonitorMethod = "GET" | "HEAD";
export type UptimeRange = "24h" | "7d" | "30d" | "90d";

export type Monitor = {
  id: string;
  websiteId: string;
  name: string;
  url: string;
  method: MonitorMethod;
  intervalSeconds: number;
  timeoutMs: number;
  degradedMs: number | null;
  failureThreshold: number;
  recipients: string[];
  paused: boolean;
  status: MonitorStatus;
  failingSince: string | null;
  lastCheckedAt: string | null;
  lastResult: CheckResult | null;
  lastStatusCode: number | null;
  lastResponseMs: number | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

export type MonitorListItem = Monitor & {
  /** Kept but not checked: the plan allows fewer monitors than exist. */
  overLimit: boolean;
  effectiveIntervalSeconds: number;
  uptime24h: number | null;
  uptime30d: number | null;
  avgMs24h: number | null;
};

export type MonitorAllowance = {
  planName: string;
  limit: number;
  used: number;
  minIntervalSeconds: number;
};

export type MonitorList = {
  monitors: MonitorListItem[];
  allowance: MonitorAllowance;
  options: { intervals: number[]; maxRecipients: number };
};

export type UptimeDay = { day: string; checks: number; down: number; degraded: number; uptime: number | null };
export type UptimeSeriesPoint = { t: number; checks: number; down: number; avgMs: number | null; p95Ms: number | null };
export type UptimeIncident = {
  id: string;
  startedAt: string;
  resolvedAt: string | null;
  cause: string;
  statusCode: number | null;
};

export type MonitorDetail = {
  monitor: Monitor;
  range: UptimeRange;
  summary: {
    checks: number;
    down: number;
    degraded: number;
    uptime: number | null;
    avgMs: number | null;
    p95Ms: number | null;
    incidents: number;
  };
  days: UptimeDay[];
  series: UptimeSeriesPoint[];
  bucketSeconds: number;
  incidents: UptimeIncident[];
};

export type MonitorInput = {
  name?: string;
  url?: string;
  method?: MonitorMethod;
  intervalSeconds?: number;
  timeoutMs?: number;
  degradedMs?: number | null;
  failureThreshold?: number;
  recipients?: string[];
  paused?: boolean;
};
