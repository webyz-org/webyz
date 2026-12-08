-- Payments read from a payment provider (Stripe, Paddle; core/revenue/providers).
-- One row per provider transaction: a payment is a positive amount, a refund
-- or chargeback a negative one with its own id. The sync upserts, so the
-- table is a ReplacingMergeTree keyed by the provider's id and reads use
-- FINAL. `session_id` and `user_id` are the visit the checkout was started
-- from when the site passed it along and it exists, else empty: the money
-- still counts, with no source. The amount columns mean what they mean on
-- `events` (migration 015). `refs` are the provider's other ids for the same
-- sale (payment intent, checkout session), so a browser event that reported
-- it under one of them is not counted a second time. Never billed: usage is
-- counted from `events` only.
CREATE TABLE IF NOT EXISTS webyz_analytics.payments (
  `website_id` String,
  `provider` LowCardinality(String),
  `transaction_id` String,
  `kind` LowCardinality(String),
  `timestamp` DateTime('UTC') CODEC(Delta(4), LZ4),
  `session_id` String,
  `user_id` String,
  `revenue_amount` Decimal64(4),
  `revenue_currency` LowCardinality(String),
  `revenue_source_amount` Decimal64(4),
  `revenue_source_currency` LowCardinality(String),
  `recurring` UInt8 DEFAULT 0,
  `refs` Array(String) CODEC(ZSTD(3)),
  `updated_at` DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(updated_at)
ORDER BY (website_id, provider, transaction_id)
SETTINGS index_granularity = 8192;
