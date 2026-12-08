import { FastifyInstance } from "fastify";

import {
  type ConnectRevenueBody,
  type RevenueProviderParams,
  type RevenueSiteParams,
  connectRevenueProviderController,
  disconnectRevenueProviderController,
  listRevenueConnectionsController,
  syncRevenueProviderController,
} from "../../controllers/revenue.controller.js";
import {
  connectRevenueBodySchema,
  revenueProviderParamsSchema,
  revenueSiteParamsSchema,
} from "../../schemas/revenue.schema.js";

/**
 * Payment provider connections for revenue (core/revenue/providers). Owner
 * or ADMIN member only, enforced in the service: these routes take and
 * replace a credential. The key is accepted here and never sent back.
 */
export default async function revenueRoutes(fastify: FastifyInstance) {
  const auth = { preHandler: [fastify.authenticate] };

  fastify.get<{ Params: RevenueSiteParams }>(
    "/websites/:siteId/revenue/connections",
    { ...auth, schema: { params: revenueSiteParamsSchema } },
    listRevenueConnectionsController,
  );

  fastify.post<{ Params: RevenueSiteParams; Body: ConnectRevenueBody }>(
    "/websites/:siteId/revenue/connections",
    { ...auth, schema: { params: revenueSiteParamsSchema, body: connectRevenueBodySchema } },
    connectRevenueProviderController,
  );

  fastify.delete<{ Params: RevenueProviderParams }>(
    "/websites/:siteId/revenue/connections/:provider",
    { ...auth, schema: { params: revenueProviderParamsSchema } },
    disconnectRevenueProviderController,
  );

  fastify.post<{ Params: RevenueProviderParams }>(
    "/websites/:siteId/revenue/connections/:provider/sync",
    { ...auth, schema: { params: revenueProviderParamsSchema } },
    syncRevenueProviderController,
  );
}
