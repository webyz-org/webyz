import { isIP } from "node:net";

/**
 * Which addresses an uptime check may connect to.
 *
 * A monitor URL is chosen by a customer and fetched from inside our network,
 * so without this anyone with an account could aim a check at Postgres, Redis,
 * ClickHouse, the Docker bridge or a cloud metadata endpoint and read the
 * answer off the result (server-side request forgery). Only globally routable
 * unicast addresses pass. Pure, so every range is tested.
 */

const parseIPv4 = (address: string): number[] | null => {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return octets.every((o) => o >= 0 && o <= 255) ? octets : null;
};

const isPublicIPv4 = ([a, b, c]: number[]): boolean => {
  if (a === 0) return false; // "this network"
  if (a === 10) return false; // private
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if (a === 127) return false; // loopback
  if (a === 169 && b === 254) return false; // link-local, cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false; // private
  if (a === 192 && b === 0 && c === 0) return false; // IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return false; // documentation
  if (a === 192 && b === 88 && c === 99) return false; // 6to4 relay anycast
  if (a === 192 && b === 168) return false; // private
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // documentation
  if (a === 203 && b === 0 && c === 113) return false; // documentation
  if (a >= 224) return false; // multicast, reserved, broadcast
  return true;
};

/** Expands an IPv6 address into its eight 16-bit groups, or null. */
const parseIPv6 = (input: string): number[] | null => {
  let address = input;
  const zone = address.indexOf("%");
  if (zone !== -1) address = address.slice(0, zone);

  // A dotted IPv4 tail ("::ffff:10.0.0.1") becomes two groups.
  const lastColon = address.lastIndexOf(":");
  const tail = address.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIPv4(tail);
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    address = `${address.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = address.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;

  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...rest];
  const values = groups.map((g) => (/^[0-9a-f]{1,4}$/i.test(g) ? parseInt(g, 16) : NaN));
  return values.length === 8 && values.every((v) => !Number.isNaN(v)) ? values : null;
};

const embeddedIPv4 = (hi: number, lo: number) => [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];

const isPublicIPv6 = (g: number[]): boolean => {
  // IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d) and NAT64
  // (64:ff9b::/96) all reach an IPv4 host, so that host decides.
  if (g.slice(0, 5).every((v) => v === 0) && (g[5] === 0xffff || g[5] === 0)) {
    if (g[5] === 0 && g[6] === 0 && g[7] <= 1) return false; // :: and ::1
    return isPublicIPv4(embeddedIPv4(g[6], g[7]));
  }
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((v) => v === 0)) {
    return isPublicIPv4(embeddedIPv4(g[6], g[7]));
  }
  // 6to4 (2002::/16) carries its IPv4 endpoint in the next two groups.
  if (g[0] === 0x2002) return isPublicIPv4(embeddedIPv4(g[1], g[2]));

  if ((g[0] & 0xfe00) === 0xfc00) return false; // unique local fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80) return false; // link-local fe80::/10
  if ((g[0] & 0xffc0) === 0xfec0) return false; // site-local, deprecated
  if ((g[0] & 0xff00) === 0xff00) return false; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false; // documentation
  if (g[0] === 0x2001 && g[1] === 0) return false; // Teredo
  // Global unicast is 2000::/3; everything else is unassigned or special.
  return (g[0] & 0xe000) === 0x2000;
};

/** True only for an IP literal that is globally routable unicast. */
export const isPublicAddress = (address: string): boolean => {
  const family = isIP(address);
  if (family === 4) {
    const octets = parseIPv4(address);
    return octets !== null && isPublicIPv4(octets);
  }
  if (family === 6) {
    const groups = parseIPv6(address);
    return groups !== null && isPublicIPv6(groups);
  }
  return false;
};

export const ALLOWED_PORTS = new Set([80, 443]);

export type TargetCheck = { ok: true; url: URL } | { ok: false; reason: string };

/**
 * Validates the shape of a monitor or redirect target, before any DNS: http
 * or https, the default ports only (so a check cannot be used to scan ports),
 * no credentials in the URL, and no literal private address. A hostname still
 * has to pass `isPublicAddress` for every address it resolves to at connect
 * time (probe.ts); this is the part that can be decided from the text alone.
 */
export const checkTarget = (raw: string): TargetCheck => {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "Enter a full URL, such as https://example.com/health" };
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: "Only http and https URLs can be monitored" };
  }
  if (url.username || url.password) {
    return { ok: false, reason: "URLs with a username or password are not supported" };
  }
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  if (!ALLOWED_PORTS.has(port)) {
    return { ok: false, reason: "Only ports 80 and 443 can be monitored" };
  }

  // WHATWG URL parsing has already normalised odd spellings of an address
  // ("2130706433", "0x7f.1", "127.1") into dotted form, so one check covers them.
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host) return { ok: false, reason: "The URL has no host" };
  if (isIP(host)) {
    if (!isPublicAddress(host)) return { ok: false, reason: "That address is not reachable from the internet" };
  } else if (host === "localhost" || host.endsWith(".localhost") || !host.includes(".")) {
    return { ok: false, reason: "That host is not reachable from the internet" };
  }

  return { ok: true, url };
};
