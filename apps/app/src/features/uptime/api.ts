import { del, get, patch, post } from "../../lib/axios";
import type { Monitor, MonitorDetail, MonitorInput, MonitorList, UptimeRange } from "./types";

const base = (siteId: string) => `/websites/${siteId}/uptime/monitors`;

export const listMonitorsApi = (siteId: string) => get<MonitorList>(base(siteId));

export const getMonitorApi = (siteId: string, monitorId: string, range: UptimeRange) =>
  get<MonitorDetail>(`${base(siteId)}/${monitorId}`, { range });

export const createMonitorApi = (siteId: string, input: MonitorInput) => post<Monitor>(base(siteId), input);

export const updateMonitorApi = (siteId: string, monitorId: string, input: MonitorInput) =>
  patch<Monitor>(`${base(siteId)}/${monitorId}`, input);

export const deleteMonitorApi = (siteId: string, monitorId: string) =>
  del<{ deleted: boolean }>(`${base(siteId)}/${monitorId}`);
