-- The free plan can be retired (FREE_PLAN=off): an account whose trial or paid
-- plan ended then has no plan, and its fallback row carries this restriction.
ALTER TYPE "SubscriptionRestriction" ADD VALUE IF NOT EXISTS 'NO_PLAN';
