import { httpGet } from "./http.js";
import { paddleSource } from "./paddle.js";
import { stripeSource } from "./stripe.js";
import type { PaymentSource, Provider } from "./types.js";

/** The real reader for a provider and key. */
export const sourceFor = (provider: Provider, key: string): PaymentSource =>
  provider === "stripe" ? stripeSource(key, httpGet) : paddleSource(key, httpGet);
