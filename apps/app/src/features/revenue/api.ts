import { del, get, post } from "../../lib/axios";
import type { RevenueConnection, RevenueConnections, RevenueProvider } from "./types";

const base = (siteId: string) => `/websites/${siteId}/revenue/connections`;

export const listRevenueConnectionsApi = (siteId: string) => get<RevenueConnections>(base(siteId));

export const connectRevenueProviderApi = (siteId: string, input: { provider: RevenueProvider; key: string }) =>
  post<RevenueConnection>(base(siteId), input);

export const disconnectRevenueProviderApi = (siteId: string, provider: RevenueProvider) =>
  del<{ disconnected: boolean }>(`${base(siteId)}/${provider}`);

export const syncRevenueProviderApi = (siteId: string, provider: RevenueProvider) =>
  post<RevenueConnection>(`${base(siteId)}/${provider}/sync`, {});
