import { FastifyReply, FastifyRequest } from "fastify";

import { sendResponse } from "../http/helper/send-response.js";
import {
  createMonitor,
  deleteMonitor,
  getMonitorDetail,
  listMonitors,
  updateMonitor,
  type MonitorInput,
  type UptimeRange,
} from "../core/uptime/monitors.service.js";

export type UptimeSiteParams = { siteId: string };
export type UptimeMonitorParams = { siteId: string; monitorId: string };
export type MonitorBody = MonitorInput;
export type MonitorDetailQuery = { range?: UptimeRange };

export const listMonitorsController = async (
  request: FastifyRequest<{ Params: UptimeSiteParams }>,
  reply: FastifyReply,
) => sendResponse(reply, await listMonitors(request.ctx, request.session.userId, request.params.siteId));

export const createMonitorController = async (
  request: FastifyRequest<{ Params: UptimeSiteParams; Body: MonitorBody }>,
  reply: FastifyReply,
) => sendResponse(reply, await createMonitor(request.ctx, request.session.userId, request.params.siteId, request.body));

export const getMonitorController = async (
  request: FastifyRequest<{ Params: UptimeMonitorParams; Querystring: MonitorDetailQuery }>,
  reply: FastifyReply,
) => {
  const { siteId, monitorId } = request.params;
  const detail = await getMonitorDetail(
    request.ctx,
    request.session.userId,
    siteId,
    monitorId,
    request.query.range ?? "24h",
  );
  return sendResponse(reply, detail);
};

export const updateMonitorController = async (
  request: FastifyRequest<{ Params: UptimeMonitorParams; Body: MonitorBody }>,
  reply: FastifyReply,
) => {
  const { siteId, monitorId } = request.params;
  return sendResponse(reply, await updateMonitor(request.ctx, request.session.userId, siteId, monitorId, request.body));
};

export const deleteMonitorController = async (
  request: FastifyRequest<{ Params: UptimeMonitorParams }>,
  reply: FastifyReply,
) => {
  const { siteId, monitorId } = request.params;
  return sendResponse(reply, await deleteMonitor(request.ctx, request.session.userId, siteId, monitorId));
};
