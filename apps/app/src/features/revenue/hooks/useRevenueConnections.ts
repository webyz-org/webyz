import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  connectRevenueProviderApi,
  disconnectRevenueProviderApi,
  listRevenueConnectionsApi,
  syncRevenueProviderApi,
} from "../api";
import type { RevenueProvider } from "../types";

const key = (siteId: string) => ["revenue-connections", siteId];

export const useRevenueConnections = (siteId: string) =>
  useQuery({
    queryKey: key(siteId),
    queryFn: () => listRevenueConnectionsApi(siteId),
    // History arrives over several runs: keep the status moving while it does.
    refetchInterval: (query) =>
      query.state.data?.connections.some((c) => c.status === "importing") ? 15_000 : false,
  });

export const useRevenueConnectionMutations = (siteId: string) => {
  const qc = useQueryClient();
  // Payments change every revenue number on the dashboard, not only this list.
  const refresh = () => qc.invalidateQueries();

  const connect = useMutation({
    mutationFn: (input: { provider: RevenueProvider; key: string }) => connectRevenueProviderApi(siteId, input),
    onSuccess: refresh,
  });
  const disconnect = useMutation({
    mutationFn: (provider: RevenueProvider) => disconnectRevenueProviderApi(siteId, provider),
    onSuccess: refresh,
  });
  const sync = useMutation({
    mutationFn: (provider: RevenueProvider) => syncRevenueProviderApi(siteId, provider),
    onSettled: refresh,
  });

  return { connect, disconnect, sync };
};
