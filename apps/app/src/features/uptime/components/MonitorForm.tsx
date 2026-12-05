import { useState } from "react";

import { Button } from "../../../shared/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../../shared/components/ui/dialog";
import { Field, SelectField } from "../../../shared/components/Field";
import type { ApiError } from "../../../lib/axios";
import { useMonitorMutations } from "../hooks/useUptime";
import { formatInterval } from "../lib/format";
import type { Monitor, MonitorAllowance, MonitorInput, MonitorMethod } from "../types";

const splitRecipients = (value: string) =>
  value
    .split(/[,\s;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

type Draft = {
  url: string;
  name: string;
  method: MonitorMethod;
  intervalSeconds: number;
  timeoutSeconds: string;
  degradedMs: string;
  failureThreshold: string;
  recipients: string;
};

const draftFor = (
  monitor: Monitor | null,
  defaults: { url: string; recipient: string; intervalSeconds: number },
): Draft =>
  monitor
    ? {
        url: monitor.url,
        name: monitor.name,
        method: monitor.method,
        intervalSeconds: monitor.intervalSeconds,
        timeoutSeconds: String(monitor.timeoutMs / 1000),
        degradedMs: monitor.degradedMs === null ? "" : String(monitor.degradedMs),
        failureThreshold: String(monitor.failureThreshold),
        recipients: monitor.recipients.join(", "),
      }
    : {
        url: defaults.url,
        name: "",
        method: "GET",
        intervalSeconds: defaults.intervalSeconds,
        timeoutSeconds: "10",
        degradedMs: "",
        failureThreshold: "2",
        recipients: defaults.recipient,
      };

/**
 * Add or edit a monitor. The server validates everything (the URL rules in
 * particular live only there); the form catches the obvious before a round
 * trip and shows whatever message comes back.
 *
 * Mounted only while open, so the draft starts from the monitor being edited
 * each time without an effect to resync it.
 */
export default function MonitorForm({
  siteId,
  monitor,
  allowance,
  intervals,
  defaultUrl,
  defaultRecipient,
  onClose,
}: {
  siteId: string;
  /** Null adds a new monitor. */
  monitor: Monitor | null;
  allowance: MonitorAllowance;
  intervals: number[];
  defaultUrl: string;
  defaultRecipient: string;
  onClose: () => void;
}) {
  const { create, update } = useMonitorMutations(siteId);
  const allowed = intervals.filter((s) => s >= allowance.minIntervalSeconds);
  const [draft, setDraft] = useState<Draft>(() =>
    draftFor(monitor, {
      url: defaultUrl,
      recipient: defaultRecipient,
      intervalSeconds: allowed.find((s) => s >= 300) ?? allowed[0] ?? 300,
    }),
  );
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));

  const timeout = Number(draft.timeoutSeconds);
  const timeoutValid = Number.isFinite(timeout) && timeout >= 1 && timeout <= 30;
  const degraded = draft.degradedMs.trim() === "" ? null : Number(draft.degradedMs);
  const degradedValid =
    degraded === null || (Number.isInteger(degraded) && degraded >= 100 && degraded < timeout * 1000);
  const threshold = Number(draft.failureThreshold);
  const thresholdValid = Number.isInteger(threshold) && threshold >= 1 && threshold <= 10;
  const urlValid = /^https?:\/\/\S+$/i.test(draft.url.trim());
  const valid = urlValid && timeoutValid && degradedValid && thresholdValid;

  const mutation = monitor ? update : create;
  const error = mutation.error as ApiError | null;

  const submit = () => {
    const data: MonitorInput = {
      url: draft.url.trim(),
      name: draft.name.trim(),
      method: draft.method,
      intervalSeconds: draft.intervalSeconds,
      timeoutMs: Math.round(timeout * 1000),
      degradedMs: degraded,
      failureThreshold: threshold,
      recipients: splitRecipients(draft.recipients),
    };
    if (monitor) update.mutate({ monitorId: monitor.id, data }, { onSuccess: onClose });
    else create.mutate(data, { onSuccess: onClose });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{monitor ? "Edit monitor" : "Add a monitor"}</DialogTitle>
          <DialogDescription>
            Webyz requests this URL on a schedule from outside your site and tells you when it stops answering.
            Nothing to install. No cookies or credentials are sent, so pick a page that works signed out.
          </DialogDescription>
        </DialogHeader>

        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && !mutation.isPending) submit();
          }}
        >
          <Field
            label="URL"
            placeholder="https://example.com/health"
            value={draft.url}
            onChange={(e) => set("url", e.target.value)}
            autoFocus={!monitor}
            error={draft.url !== "" && !urlValid}
            helperText={draft.url !== "" && !urlValid ? "A full http or https URL" : undefined}
          />
          <Field
            label="Name"
            placeholder="Optional. Defaults to the address."
            maxLength={80}
            value={draft.name}
            onChange={(e) => set("name", e.target.value)}
          />

          <div className="grid gap-3 sm:grid-cols-2">
            <SelectField
              label="Check"
              value={draft.intervalSeconds}
              onChange={(e) => set("intervalSeconds", Number(e.target.value))}
              helperText={
                allowed.length < intervals.length
                  ? `The ${allowance.planName} plan checks ${formatInterval(allowance.minIntervalSeconds).toLowerCase()} at the fastest.`
                  : undefined
              }
            >
              {intervals.map((seconds) => (
                <option key={seconds} value={seconds} disabled={seconds < allowance.minIntervalSeconds}>
                  {formatInterval(seconds)}
                </option>
              ))}
            </SelectField>
            <SelectField
              label="Request"
              value={draft.method}
              onChange={(e) => set("method", e.target.value as MonitorMethod)}
              helperText="HEAD is lighter; a few servers refuse it."
            >
              <option value="GET">GET</option>
              <option value="HEAD">HEAD</option>
            </SelectField>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <Field
              label="Timeout (seconds)"
              type="number"
              min={1}
              max={30}
              inputMode="numeric"
              value={draft.timeoutSeconds}
              onChange={(e) => set("timeoutSeconds", e.target.value)}
              error={!timeoutValid}
              helperText={!timeoutValid ? "1 to 30" : undefined}
            />
            <Field
              label="Slow above (ms)"
              type="number"
              min={100}
              inputMode="numeric"
              placeholder="Off"
              value={draft.degradedMs}
              onChange={(e) => set("degradedMs", e.target.value)}
              error={!degradedValid}
              helperText={!degradedValid ? "100 up to the timeout" : undefined}
            />
            <Field
              label="Failures before down"
              type="number"
              min={1}
              max={10}
              inputMode="numeric"
              value={draft.failureThreshold}
              onChange={(e) => set("failureThreshold", e.target.value)}
              error={!thresholdValid}
              helperText={!thresholdValid ? "1 to 10" : undefined}
            />
          </div>

          <Field
            label="Email when it goes down and when it recovers"
            placeholder={defaultRecipient || "you@example.com"}
            value={draft.recipients}
            onChange={(e) => set("recipients", e.target.value)}
            helperText="Up to 10 addresses, separated by commas. Leave empty for no emails."
          />

          {error && <p className="text-sm text-danger">{error.message ?? "Something went wrong"}</p>}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={mutation.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid || mutation.isPending}>
              {mutation.isPending ? "Saving..." : monitor ? "Save" : "Add monitor"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
