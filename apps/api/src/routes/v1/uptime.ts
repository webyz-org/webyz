import { FastifyInstance } from "fastify";

import {
  type MonitorBody,
  type MonitorDetailQuery,
  type UptimeMonitorParams,
  type UptimeSiteParams,
  createMonitorController,
  deleteMonitorController,
  getMonitorController,
  listMonitorsController,
  updateMonitorController,
} from "../../controllers/uptime.controller.js";
import {
  createMonitorBodySchema,
  monitorDetailQuerySchema,
  updateMonitorBodySchema,
  uptimeMonitorParamsSchema,
  uptimeSiteParamsSchema,
} from "../../schemas/uptime.schema.js";

/**
 * Uptime monitors per site (core/uptime). Reading needs any access to the
 * site; changing needs the owner or an ADMIN member (enforced in the
 * service). How many monitors exist and how often they check is the site
 * owner's plan (`uptime_monitors`, `uptime_checks_per_hour`), enforced on
 * create and update and again by the scheduler on every run.
 */
export default async function uptimeRoutes(fastify: FastifyInstance) {
  const auth = { preHandler: [fastify.authenticate] };

  fastify.get<{ Params: UptimeSiteParams }>(
    "/websites/:siteId/uptime/monitors",
    { ...auth, schema: { params: uptimeSiteParamsSchema } },
    listMonitorsController,
  );

  fastify.post<{ Params: UptimeSiteParams; Body: MonitorBody }>(
    "/websites/:siteId/uptime/monitors",
    { ...auth, schema: { params: uptimeSiteParamsSchema, body: createMonitorBodySchema } },
    createMonitorController,
  );

  fastify.get<{ Params: UptimeMonitorParams; Querystring: MonitorDetailQuery }>(
    "/websites/:siteId/uptime/monitors/:monitorId",
    { ...auth, schema: { params: uptimeMonitorParamsSchema, querystring: monitorDetailQuerySchema } },
    getMonitorController,
  );

  fastify.patch<{ Params: UptimeMonitorParams; Body: MonitorBody }>(
    "/websites/:siteId/uptime/monitors/:monitorId",
    { ...auth, schema: { params: uptimeMonitorParamsSchema, body: updateMonitorBodySchema } },
    updateMonitorController,
  );

  fastify.delete<{ Params: UptimeMonitorParams }>(
    "/websites/:siteId/uptime/monitors/:monitorId",
    { ...auth, schema: { params: uptimeMonitorParamsSchema } },
    deleteMonitorController,
  );
}
