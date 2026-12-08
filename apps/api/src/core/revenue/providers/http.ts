import axios from "axios";

import { ProviderError, type HttpGet } from "./types.js";

/**
 * The one place provider requests leave from. The hosts are fixed by each
 * provider module (never customer-chosen), redirects are refused so a key is
 * never replayed to another host, and an error carries the status only: a
 * provider's error body can echo the request, and the request holds a key.
 */
export const httpGet: HttpGet = async (url, headers) => {
  try {
    const res = await axios.get(url, {
      headers: { Accept: "application/json", ...headers },
      timeout: 20_000,
      maxRedirects: 0,
      maxContentLength: 20 * 1024 * 1024,
      validateStatus: (status) => status === 200,
    });
    return res.data as unknown;
  } catch (err) {
    const status = axios.isAxiosError(err) ? err.response?.status : undefined;
    if (status === 401 || status === 403) {
      throw new ProviderError("The provider refused the key. Check that it is active and can read payments.", "auth");
    }
    if (status === 429) throw new ProviderError("The provider is rate limiting requests.", "rate_limit");
    if (status && status >= 500) throw new ProviderError(`The provider answered ${status}.`, "unavailable");
    if (status) throw new ProviderError(`The provider answered ${status}.`);
    throw new ProviderError("The provider could not be reached.", "unavailable");
  }
};
