import { FastifyReply, FastifyRequest } from "fastify";

import { sendResponse } from "../http/helper/send-response.js";
import {
  createPlan,
  deactivatePlan,
  getAllActivePlans,
  getPlanById,
  getUserPlan,
  updatePlan,
} from "../core/plan/plan.service.js";
import { notFound } from "../errors/http-errors.js";
import { BILLING_CONFIG } from "../core/billing/catalog/billing.config.js";
import { BILLING_ENABLED } from "../config/env.js";
import { freePlanRetired } from "../core/billing/no-plan/no-plan.js";
import { getLifetimeOffer } from "../core/billing/lifetime/lifetime.service.js";

export const createPlanController = async (
  request: FastifyRequest,
  reply: FastifyReply,
) => {
  const plan = await createPlan(request.ctx, request.body as any);
  return sendResponse(reply, plan, { statusCode: 201 });
};

export const updatePlanController = async (
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) => {
  const plan = await updatePlan(
    request.ctx,
    request.params.id,
    request.body as any,
  );
  return sendResponse(reply, plan);
};

/**
 * Public plan list. Two facts ride with it so neither front end has to guess:
 *
 *  - `meta.pricing.status`: "final" once pricing is approved, "placeholder"
 *    while the numbers are modelling values, so the page can label them.
 *  - `purchasable` per plan and `meta.billing`: a plan can be bought only when
 *    the payment provider is configured and the plan has a price id. Until
 *    then the pricing page and the billing page say so instead of offering a
 *    checkout that would fail, and describe what a new account gets instead
 *    (the trial). Both light up automatically once the provider is wired.
 */
export const getPlansController = async (
  request: FastifyRequest,
  reply: FastifyReply,
) => {
  // With the free plan retired the fallback row is not something to offer.
  const rows = (await getAllActivePlans(request.ctx)).filter((plan) => !(plan.isFree && freePlanRetired()));
  const plans = rows.map((plan) => ({
    ...plan,
    purchasable: !plan.isFree && BILLING_ENABLED && Boolean(plan.providerPriceMonthlyId),
  }));
  // The lifetime plan is not a card in the grid (it is not public): it is
  // offered on its own, with the live seat counter. Null when sold out of
  // tiers or not seeded.
  const lifetime = await getLifetimeOffer(request.ctx, { billingEnabled: BILLING_ENABLED });
  return sendResponse(reply, plans, {
    meta: {
      lifetime,
      pricing: {
        status: BILLING_CONFIG.pricingFinal ? "final" : "placeholder",
        currency: BILLING_CONFIG.currency,
        meterUnitEvents: BILLING_CONFIG.usage.meterUnitEvents,
      },
      billing: {
        enabled: BILLING_ENABLED,
        // False once the free plan is retired: after the trial an account
        // needs a paid plan, and both pricing pages say so from this.
        freePlan: !freePlanRetired(),
        noPlan: freePlanRetired()
          ? { readOnlyDays: BILLING_CONFIG.noPlan.readOnlyDays, deleteAfterDays: BILLING_CONFIG.noPlan.deleteAfterDays }
          : null,
        purchasable: plans.some((p) => p.purchasable),
        trial: BILLING_CONFIG.trial.enabled
          ? { days: BILLING_CONFIG.trial.days, planCode: BILLING_CONFIG.trial.planCode }
          : null,
      },
    },
  });
};

export const getPlanController = async (
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) => {
  const plan = await getPlanById(request.ctx, request.params.id);
  if (!plan) throw notFound("Plan not found");
  return sendResponse(reply, plan);
};

export const deactivatePlanController = async (
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) => {
  const plan = await deactivatePlan(request.ctx, request.params.id);
  return sendResponse(reply, plan);
};

export const getCurrentUserPlanController = async (
  request: FastifyRequest,
  reply: FastifyReply,
) => {
  const data = await getUserPlan(request.ctx, request.session.userId);
  return sendResponse(reply, data);
};
