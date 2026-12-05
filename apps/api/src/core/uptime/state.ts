/**
 * The up/down state machine of a monitor, with no I/O.
 *
 * A single failed check proves little: a dropped packet or a restart reads
 * the same as an outage. So a monitor goes DOWN only after
 * `failureThreshold` failures in a row, and the checks in between come a
 * minute apart rather than a whole interval, so a five-minute monitor confirms
 * an outage in about a minute instead of ten. "degraded" (answered, but slower
 * than the monitor's threshold) is a property of one check, never an outage.
 */

export type CheckResult = "up" | "degraded" | "down";
export type MonitorStatus = "PENDING" | "UP" | "DOWN";

export type MonitorState = {
  status: MonitorStatus;
  consecutiveFailures: number;
  /** When the current run of failures began; the incident's start time. */
  failingSince: Date | null;
};

export type Transition = "went_down" | "recovered" | null;

export const applyCheck = (
  state: MonitorState,
  result: CheckResult,
  failureThreshold: number,
  now: Date,
): MonitorState & { transition: Transition } => {
  if (result !== "down") {
    return {
      status: "UP",
      consecutiveFailures: 0,
      failingSince: null,
      transition: state.status === "DOWN" ? "recovered" : null,
    };
  }

  const consecutiveFailures = state.consecutiveFailures + 1;
  const failingSince = state.failingSince ?? now;

  if (state.status === "DOWN") {
    return { status: "DOWN", consecutiveFailures, failingSince, transition: null };
  }
  if (consecutiveFailures >= Math.max(1, failureThreshold)) {
    return { status: "DOWN", consecutiveFailures, failingSince, transition: "went_down" };
  }
  // Failing, not yet confirmed: the status the customer sees does not change.
  return { status: state.status, consecutiveFailures, failingSince, transition: null };
};

/** Gap before the confirming check after an unconfirmed failure. */
export const CONFIRM_DELAY_SECONDS = 60;
/** A down monitor is rechecked at least this often, so recovery is noticed promptly. */
export const DOWN_RECHECK_SECONDS = 300;

/**
 * Seconds until the next check. `intervalSeconds` is the interval the plan
 * allows (already clamped by the caller).
 */
export const nextCheckDelaySeconds = (
  state: Pick<MonitorState, "status" | "consecutiveFailures">,
  intervalSeconds: number,
): number => {
  if (state.status === "DOWN") return Math.min(intervalSeconds, DOWN_RECHECK_SECONDS);
  if (state.consecutiveFailures > 0) return Math.min(intervalSeconds, CONFIRM_DELAY_SECONDS);
  return intervalSeconds;
};

/** Turns one probe's outcome into the check result the state machine reads. */
export const classifyCheck = (probe: { ok: boolean; responseMs: number }, degradedMs: number | null): CheckResult => {
  if (!probe.ok) return "down";
  return degradedMs !== null && probe.responseMs > degradedMs ? "degraded" : "up";
};

export const formatDuration = (ms: number): string => {
  const totalMinutes = Math.max(1, Math.round(ms / 60_000));
  if (totalMinutes < 60) return `${totalMinutes} minute${totalMinutes === 1 ? "" : "s"}`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours < 24) return minutes ? `${hours} h ${minutes} min` : `${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours ? `${days} d ${restHours} h` : `${days} day${days === 1 ? "" : "s"}`;
};
