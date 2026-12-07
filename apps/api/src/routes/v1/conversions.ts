import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { isDemoSite } from "../../core/demo/demo.config.js";
import { siteAccessDenied } from "../../errors/domain-errors.js";
import { unauthorized } from "../../errors/http-errors.js";

import {
  createFunnelController,
  deleteFunnelController,
  getFunnelAnalysisController,
  getGoalDetailController,
  listFunnelsController,
  updateFunnelController,
} from "../../controllers/conversions.controller.js";
import type { FunnelInput } from "../../core/analytics/funnels.service.js";

type SiteParams = { siteId: string };
type FunnelParams = SiteParams & { funnelId: string };

const funnelBodySchema = {
  type: "object",
  properties: {
    name: { type: "string", minLength: 1, maxLength: 120 },
    steps: {
      type: "array",
      minItems: 2,
      maxItems: 8,
      items: {
        type: "object",
        properties: {
          label: { type: "string", maxLength: 120 },
          eventName: { type: "string", maxLength: 120 },
          pagePath: { type: "string", maxLength: 500 },
        },
        additionalProperties: false,
      },
    },
  },
  required: ["name", "steps"],
  additionalProperties: false,
};

/**
 * Funnels CRUD + analysis, and goal detail. Members only, with one exception:
 * the three reads also answer for the generated demo site (core/demo), whose
 * visitors are signed out (`readSite` below). A public share of a customer's
 * site still gets none of this.
 */
export default async function conversionsRoutes(fastify: FastifyInstance) {
  // Funnels are a plan feature: the authenticated user's plan must include
  // them (ownership of the site is then checked by the controller).
  // authorizeSite runs first so the entitlement is the site owner's plan, not
  // the caller's: a member manages funnels on the owner's plan.
  const funnels = { preHandler: [fastify.authenticate, fastify.authorizeSite, fastify.requireEntitlement("funnels")] };
  // Reads: a member as before, or anyone on the demo site. A signed-out
  // caller anywhere else gets the 401 these routes always gave, whatever the
  // site is (private, shared or missing), so nothing about it leaks.
  type Guard = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  const optionalAuthenticate = fastify.optionalAuthenticate as unknown as Guard;
  const authorizeSite = fastify.authorizeSite as unknown as Guard;
  const readSite = async (request: FastifyRequest, reply: FastifyReply) => {
    await optionalAuthenticate(request, reply);
    const signedIn = Boolean(request.session?.userId);
    try {
      await authorizeSite(request, reply);
    } catch (err) {
      if (!signedIn) throw unauthorized("Authentication required");
      throw err;
    }
    if (request.siteRole === "public" && !isDemoSite(request.website)) {
      throw signedIn ? siteAccessDenied() : unauthorized("Authentication required");
    }
  };
  const read = { preHandler: [readSite] };
  const readFunnels = { preHandler: [...read.preHandler, fastify.requireEntitlement("funnels")] };

  fastify.get<{ Params: SiteParams }>(
    "/websites/:siteId/funnels",
    readFunnels,
    listFunnelsController,
  );

  fastify.post<{ Params: SiteParams; Body: FunnelInput }>(
    "/websites/:siteId/funnels",
    { ...funnels, schema: { body: funnelBodySchema } },
    createFunnelController,
  );

  fastify.patch<{ Params: FunnelParams; Body: FunnelInput }>(
    "/websites/:siteId/funnels/:funnelId",
    { ...funnels, schema: { body: funnelBodySchema } },
    updateFunnelController,
  );

  fastify.delete<{ Params: FunnelParams }>(
    "/websites/:siteId/funnels/:funnelId",
    funnels,
    deleteFunnelController,
  );

  fastify.get<{ Params: FunnelParams }>(
    "/websites/:siteId/funnels/:funnelId/analysis",
    readFunnels,
    getFunnelAnalysisController,
  );

  fastify.get<{ Params: SiteParams & { goalId: string } }>(
    "/websites/:siteId/goals/:goalId/detail",
    read,
    getGoalDetailController,
  );
}
