import type { Redis } from "ioredis";

/**
 * One order, one event.
 *
 * A thank-you page that is reloaded, restored from the back-forward cache or
 * opened again from an email fires its purchase event again, and every tool
 * that takes revenue from the browser counts the sale twice unless the site
 * guards against it (Plausible's documentation leaves that to the customer,
 * Umami has no order id at all). Here an event that carries revenue and an
 * `order_id` is accepted once per site and order for `ORDER_TTL_SECONDS`;
 * a repeat is dropped whole, so the conversion is not counted twice either.
 *
 * Redis is the memory. When it is down the event is accepted: a possible
 * duplicate is better than a lost sale, and Redis is never the reason ingest
 * stops (lib/redis-client.ts).
 */
export const ORDER_TTL_SECONDS = 30 * 24 * 60 * 60;

type DedupRedis = Pick<Redis, "set">;

export const orderKey = (websiteId: string, orderId: string): string =>
  `revenue:order:${websiteId}:${orderId}`;

/** True the first time an order is seen, false for a repeat. */
export const claimOrder = async (
  redis: DedupRedis | undefined,
  websiteId: string,
  orderId: string,
): Promise<boolean> => {
  if (!redis || !orderId) return true;
  try {
    const set = await redis.set(orderKey(websiteId, orderId), "1", "EX", ORDER_TTL_SECONDS, "NX");
    return set === "OK";
  } catch {
    return true;
  }
};
