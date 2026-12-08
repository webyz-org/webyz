import { FastifyReply, FastifyRequest } from "fastify";

import {
  connectRevenueProvider,
  disconnectRevenueProvider,
  listRevenueConnections,
  syncRevenueProviderNow,
} from "../core/revenue/providers/connections.service.js";
import { sendResponse } from "../http/helper/send-response.js";

export type RevenueSiteParams = { siteId: string };
export type RevenueProviderParams = { siteId: string; provider: string };
export type ConnectRevenueBody = { provider: string; key: string };

export const listRevenueConnectionsController = async (
  request: FastifyRequest<{ Params: RevenueSiteParams }>,
  reply: FastifyReply,
) => sendResponse(reply, await listRevenueConnections(request.ctx, request.session.userId, request.params.siteId));

export const connectRevenueProviderController = async (
  request: FastifyRequest<{ Params: RevenueSiteParams; Body: ConnectRevenueBody }>,
  reply: FastifyReply,
) =>
  sendResponse(
    reply,
    await connectRevenueProvider(request.ctx, request.session.userId, request.params.siteId, request.body),
  );

export const disconnectRevenueProviderController = async (
  request: FastifyRequest<{ Params: RevenueProviderParams }>,
  reply: FastifyReply,
) => {
  const { siteId, provider } = request.params;
  return sendResponse(reply, await disconnectRevenueProvider(request.ctx, request.session.userId, siteId, provider));
};

export const syncRevenueProviderController = async (
  request: FastifyRequest<{ Params: RevenueProviderParams }>,
  reply: FastifyReply,
) => {
  const { siteId, provider } = request.params;
  return sendResponse(reply, await syncRevenueProviderNow(request.ctx, request.session.userId, siteId, provider));
};
