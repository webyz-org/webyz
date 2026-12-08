-- Revenue: a custom event may carry a monetary amount (tracker props
-- `revenue`, `currency`, `order_id`; core/revenue). Two pairs are kept, as
-- Plausible does: what the site sent (`revenue_source_*`, never rewritten)
-- and the amount in the site's reporting currency at the rate of the day it
-- arrived (`revenue_amount`, `revenue_currency`). When no rate was known the
-- second pair repeats the first, and reads convert it with the current rate
-- (db/clickhouse/revenue.ts), which is also what makes a later change of the
-- site's currency safe. An event without revenue has an empty
-- `revenue_currency`; a refund is a negative amount.
ALTER TABLE webyz_analytics.events
  ADD COLUMN IF NOT EXISTS `revenue_amount` Decimal64(4) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS `revenue_currency` LowCardinality(String) DEFAULT '',
  ADD COLUMN IF NOT EXISTS `revenue_source_amount` Decimal64(4) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS `revenue_source_currency` LowCardinality(String) DEFAULT '',
  ADD COLUMN IF NOT EXISTS `order_id` String DEFAULT '' CODEC(ZSTD(3));
