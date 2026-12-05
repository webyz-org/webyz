const siteId = { type: "string", minLength: 1 };
const monitorId = { type: "string", minLength: 1, maxLength: 64 };

const monitorProperties = {
  name: { type: "string", maxLength: 80 },
  url: { type: "string", minLength: 1, maxLength: 2000 },
  method: { type: "string", enum: ["GET", "HEAD"] },
  intervalSeconds: { type: "integer", minimum: 60, maximum: 86_400 },
  timeoutMs: { type: "integer", minimum: 1_000, maximum: 30_000 },
  degradedMs: { type: ["integer", "null"], minimum: 100, maximum: 30_000 },
  failureThreshold: { type: "integer", minimum: 1, maximum: 10 },
  recipients: { type: "array", items: { type: "string", maxLength: 254 }, maxItems: 10 },
  paused: { type: "boolean" },
};

export const uptimeSiteParamsSchema = {
  type: "object",
  properties: { siteId },
  required: ["siteId"],
};

export const uptimeMonitorParamsSchema = {
  type: "object",
  properties: { siteId, monitorId },
  required: ["siteId", "monitorId"],
};

export const createMonitorBodySchema = {
  type: "object",
  properties: monitorProperties,
  required: ["url"],
  additionalProperties: false,
};

export const updateMonitorBodySchema = {
  type: "object",
  properties: monitorProperties,
  minProperties: 1,
  additionalProperties: false,
};

export const monitorDetailQuerySchema = {
  type: "object",
  properties: { range: { type: "string", enum: ["24h", "7d", "30d", "90d"] } },
};
