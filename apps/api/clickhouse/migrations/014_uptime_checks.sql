-- One row per uptime check (core/uptime). The monitor's configuration and
-- current state live in Postgres (`uptime_monitors`); this is the history the
-- Uptime page reads: uptime percentage, response times, the daily bars.
--
-- `result` is up, degraded (answered, slower than the monitor's threshold) or
-- down. `response_ms` is the time to the final response headers, across any
-- redirects. `error` is drawn from a small fixed vocabulary (probe.ts), which
-- is why it can be LowCardinality. `location` names where the check ran from;
-- there is one location today, and the column means adding a second needs no
-- migration.
--
-- At most one check a minute per monitor, so about half a million rows a year
-- for the busiest monitor. Never billed: billing reads `events` only.
CREATE TABLE IF NOT EXISTS webyz_analytics.uptime_checks (
  `website_id` String,
  `monitor_id` String,
  `timestamp` DateTime('UTC') CODEC(Delta(4), LZ4),
  `result` LowCardinality(String),
  `status_code` UInt16,
  `response_ms` UInt32,
  `error` LowCardinality(String),
  `location` LowCardinality(String) DEFAULT 'default'
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(timestamp)
ORDER BY (website_id, monitor_id, timestamp)
TTL timestamp + INTERVAL 400 DAY
SETTINGS index_granularity = 8192;
