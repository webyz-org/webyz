-- The buyer behind a provider payment, as the one-way hash the sync already
-- derives from the provider's customer id (core/revenue/providers
-- `customerVisitor`). Kept on every row, attributed or not, so a later
-- payment by the same customer (a renewal, a second order) can be credited
-- to the visit of that customer's first attributed payment. Empty for rows
-- with no customer (a Stripe refund, a guest charge).
ALTER TABLE webyz_analytics.payments
  ADD COLUMN IF NOT EXISTS `customer` String DEFAULT '' AFTER `user_id`;
