const siteId = { type: "string", minLength: 1 };
const provider = { type: "string", minLength: 1, maxLength: 32 };

export const revenueSiteParamsSchema = {
  type: "object",
  properties: { siteId },
  required: ["siteId"],
};

export const revenueProviderParamsSchema = {
  type: "object",
  properties: { siteId, provider },
  required: ["siteId", "provider"],
};

export const connectRevenueBodySchema = {
  type: "object",
  properties: { provider, key: { type: "string", minLength: 1, maxLength: 400 } },
  required: ["provider", "key"],
  additionalProperties: false,
};
