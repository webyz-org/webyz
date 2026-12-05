import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";

import { checkTarget, isPublicAddress, type TargetCheck } from "./safe-address.js";

/**
 * One uptime check: a single request from this server, timed to the response
 * headers, never reading the body.
 *
 * This is the only code in the API that fetches a host a customer typed in,
 * so it is written against server-side request forgery rather than for
 * convenience:
 *
 * - every hop (the monitor URL and each redirect) passes `checkTarget`;
 * - the address is validated inside the socket's own `lookup`, so the address
 *   that was checked is the address connected to. Resolving first and
 *   connecting by name afterwards would let a hostile DNS server answer the
 *   check with a public address and the connection with 127.0.0.1;
 * - a hostname must resolve to public addresses only;
 * - redirects are followed by hand, at most `MAX_REDIRECTS`, never by the
 *   HTTP client;
 * - no connection is reused (`agent: false`), no credential or cookie is
 *   sent, and certificates are verified, so an expired one reads as down.
 */

export const MAX_REDIRECTS = 3;
export const USER_AGENT = "WebyzUptime/1.0 (+https://webyz.io/docs/uptime)";

export type ProbeMethod = "GET" | "HEAD";

export type ProbeResult = {
  ok: boolean;
  /** Status of the final response, 0 when there was none. */
  statusCode: number;
  /** Milliseconds from the first request to the final response headers. */
  responseMs: number;
  /** Empty when ok. Drawn from a small fixed vocabulary, never raw error text. */
  error: string;
};

type Lookup = (
  hostname: string,
  options: { all: true },
  callback: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

export type ProbeDeps = {
  checkTarget: (raw: string) => TargetCheck;
  isAllowedAddress: (address: string) => boolean;
  lookup: Lookup;
};

const defaultDeps: ProbeDeps = {
  checkTarget,
  isAllowedAddress: isPublicAddress,
  lookup: (hostname, options, callback) => dnsLookup(hostname, options, callback),
};

const blocked = () => Object.assign(new Error("address not allowed"), { code: "EBLOCKED" });

/** The `lookup` handed to the socket: resolve, refuse anything non-public, pin. */
const guardedLookup =
  (deps: ProbeDeps) =>
  (
    hostname: string,
    options: { all?: boolean },
    callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
  ) => {
    deps.lookup(hostname, { all: true }, (err, addresses) => {
      if (err) return callback(err, "", 0);
      if (!addresses.length || addresses.some((a) => !deps.isAllowedAddress(a.address))) {
        return callback(blocked(), "", 0);
      }
      if (options.all) return callback(null, addresses);
      callback(null, addresses[0].address, addresses[0].family);
    });
  };

const requestOnce = (url: URL, method: ProbeMethod, timeoutMs: number, deps: ProbeDeps) =>
  new Promise<{ statusCode: number; location: string | undefined }>((resolve, reject) => {
    const lib = url.protocol === "https:" ? https : http;
    const req = lib.request(
      url,
      {
        method,
        agent: false,
        lookup: guardedLookup(deps) as never,
        signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
        headers: { "user-agent": USER_AGENT, accept: "*/*" },
      },
      (res) => {
        resolve({ statusCode: res.statusCode ?? 0, location: res.headers.location });
        // The headers are the answer; the body is never read.
        res.destroy();
      },
    );
    req.on("error", reject);
    req.end();
  });

const TLS_ERRORS: Record<string, string> = {
  CERT_HAS_EXPIRED: "TLS certificate expired",
  CERT_NOT_YET_VALID: "TLS certificate not yet valid",
  DEPTH_ZERO_SELF_SIGNED_CERT: "TLS certificate is self-signed",
  SELF_SIGNED_CERT_IN_CHAIN: "TLS certificate is self-signed",
  ERR_TLS_CERT_ALTNAME_INVALID: "TLS certificate does not match the host",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "TLS certificate chain is incomplete",
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: "TLS certificate chain is incomplete",
};

/** Maps a failure onto the fixed vocabulary stored with the check. */
export const describeError = (err: unknown, timeoutMs: number): string => {
  const e = err as NodeJS.ErrnoException;
  const code = e?.code ?? "";
  if (e?.name === "TimeoutError" || e?.name === "AbortError" || code === "ABORT_ERR" || code === "ETIMEDOUT") {
    return `Timed out after ${Math.round(timeoutMs / 1000)} s`;
  }
  if (code === "EBLOCKED") return "Address not allowed";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "ENODATA") return "DNS lookup failed";
  if (code === "ECONNREFUSED") return "Connection refused";
  if (code === "ECONNRESET" || code === "EPIPE") return "Connection reset";
  if (code === "EHOSTUNREACH" || code === "ENETUNREACH") return "Host unreachable";
  if (TLS_ERRORS[code]) return TLS_ERRORS[code];
  if (code.startsWith("ERR_TLS") || code.startsWith("ERR_SSL") || code.includes("CERT")) return "TLS error";
  if (code === "HPE_INVALID_CONSTANT" || code.startsWith("HPE_")) return "Invalid HTTP response";
  return "Connection failed";
};

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export const probeUrl = async (
  rawUrl: string,
  options: { method: ProbeMethod; timeoutMs: number },
  deps: ProbeDeps = defaultDeps,
): Promise<ProbeResult> => {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const fail = (error: string, statusCode = 0): ProbeResult => ({ ok: false, statusCode, responseMs: elapsed(), error });

  let current = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const target = deps.checkTarget(current);
    if (!target.ok) return fail("Address not allowed");

    // One budget for the whole chain, so three slow redirects cannot triple it.
    const remaining = options.timeoutMs - elapsed();
    if (remaining <= 0) return fail(describeError({ name: "TimeoutError" }, options.timeoutMs));

    let response: { statusCode: number; location: string | undefined };
    try {
      response = await requestOnce(target.url, options.method, remaining, deps);
    } catch (err) {
      return fail(describeError(err, options.timeoutMs));
    }

    if (REDIRECTS.has(response.statusCode) && response.location) {
      try {
        current = new URL(response.location, target.url).toString();
      } catch {
        return fail("Invalid redirect", response.statusCode);
      }
      continue;
    }

    const ok = response.statusCode >= 200 && response.statusCode < 400;
    return { ok, statusCode: response.statusCode, responseMs: elapsed(), error: ok ? "" : `HTTP ${response.statusCode}` };
  }

  return fail("Too many redirects");
};
