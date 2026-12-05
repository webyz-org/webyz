import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { createMonitorApi, deleteMonitorApi, getMonitorApi, listMonitorsApi, updateMonitorApi } from "../api";
import type { MonitorInput, UptimeRange } from "../types";

export const uptimeKey = (siteId: string) => ["uptime", siteId];

/** Checks run every minute at the fastest, so a minute is as fresh as the page can be. */
const REFRESH_MS = 60_000;

export const useMonitors = (siteId?: string) =>
  useQuery({
    queryKey: [...uptimeKey(siteId ?? ""), "list"],
    queryFn: () => listMonitorsApi(siteId!),
    enabled: Boolean(siteId),
    refetchInterval: REFRESH_MS,
  });

export const useMonitorDetail = (siteId: string | undefined, monitorId: string | undefined, range: UptimeRange) =>
  useQuery({
    queryKey: [...uptimeKey(siteId ?? ""), "detail", monitorId, range],
    queryFn: () => getMonitorApi(siteId!, monitorId!, range),
    enabled: Boolean(siteId && monitorId),
    refetchInterval: REFRESH_MS,
    // Switching range keeps the last one on screen instead of flashing a skeleton.
    placeholderData: (previous) => (previous?.monitor.id === monitorId ? previous : undefined),
  });

export const useMonitorMutations = (siteId: string) => {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: uptimeKey(siteId) });

  const create = useMutation({
    mutationFn: (input: MonitorInput) => createMonitorApi(siteId, input),
    onSuccess: refresh,
  });

  const update = useMutation({
    mutationFn: (input: { monitorId: string; data: MonitorInput }) =>
      updateMonitorApi(siteId, input.monitorId, input.data),
    onSuccess: refresh,
  });

  const remove = useMutation({
    mutationFn: (monitorId: string) => deleteMonitorApi(siteId, monitorId),
    onSuccess: refresh,
  });

  return { create, update, remove };
};
