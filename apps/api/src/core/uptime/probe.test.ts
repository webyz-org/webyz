import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";

import { probeUrl, type ProbeDeps } from "./probe.js";
import { checkTarget, isPublicAddress } from "./safe-address.js";

/**
 * The probe against a real local HTTP server. The server is on loopback and a
 * random port, both of which the production rules refuse, so these tests swap
 * the rules for permissive ones; the last block puts the real rules back and
 * checks that they hold at each layer.
 */

let server: http.Server;
let base = "";
const seen: { method: string; url: string; headers: http.IncomingHttpHeaders }[] = [];

before(async () => {
  server = http.createServer((req, res) => {
    seen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers });
    const url = req.url ?? "/";
    if (url === "/ok") return void res.writeHead(200).end("fine");
    if (url === "/missing") return void res.writeHead(404).end();
    if (url === "/broken") return void res.writeHead(503).end();
    if (url === "/slow") return void setTimeout(() => res.writeHead(200).end(), 2_000);
    if (url === "/redirect") return void res.writeHead(302, { location: "/ok" }).end();
    if (url === "/loop") return void res.writeHead(302, { location: "/loop" }).end();
    if (url === "/to-internal") return void res.writeHead(302, { location: "http://internal.test/secret" }).end();
    if (url === "/big") {
      // Headers, then a body that never ends: the probe must not wait for it.
      res.writeHead(200);
      const timer = setInterval(() => res.write("x".repeat(1024)), 20);
      res.on("close", () => clearInterval(timer));
      return;
    }
    res.writeHead(200).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => new Promise<void>((resolve) => server.close(() => resolve())));

const open: ProbeDeps = {
  checkTarget: (raw) => {
    // Still refuse the one host the redirect test aims at an "internal" name.
    const url = new URL(raw);
    return url.hostname === "internal.test" ? { ok: false, reason: "blocked" } : { ok: true, url };
  },
  isAllowedAddress: () => true,
  lookup: (_hostname, _options, callback) => callback(null, [{ address: "127.0.0.1", family: 4 }]),
};

const probe = (path: string, timeoutMs = 5_000, method: "GET" | "HEAD" = "GET") =>
  probeUrl(`${base}${path}`, { method, timeoutMs }, open);

describe("probeUrl", () => {
  it("reports a 200 as ok with a response time", async () => {
    const result = await probe("/ok");
    assert.equal(result.ok, true);
    assert.equal(result.statusCode, 200);
    assert.equal(result.error, "");
    assert.ok(result.responseMs >= 0 && result.responseMs < 2_000);
  });

  it("reports 4xx and 5xx as down with the status", async () => {
    assert.deepEqual(
      { ...(await probe("/missing")), responseMs: 0 },
      { ok: false, statusCode: 404, responseMs: 0, error: "HTTP 404" },
    );
    assert.equal((await probe("/broken")).error, "HTTP 503");
  });

  it("times out instead of waiting", async () => {
    const result = await probe("/slow", 300);
    assert.equal(result.ok, false);
    assert.match(result.error, /^Timed out/);
    assert.ok(result.responseMs < 1_500);
  });

  it("follows a redirect and reports the final status", async () => {
    const result = await probe("/redirect");
    assert.equal(result.ok, true);
    assert.equal(result.statusCode, 200);
  });

  it("gives up on a redirect loop", async () => {
    const result = await probe("/loop");
    assert.equal(result.ok, false);
    assert.equal(result.error, "Too many redirects");
  });

  it("checks every redirect target, not only the first URL", async () => {
    const result = await probe("/to-internal");
    assert.equal(result.ok, false);
    assert.equal(result.error, "Address not allowed");
    assert.equal(seen.some((r) => r.url === "/secret"), false);
  });

  it("answers from the headers without reading an endless body", async () => {
    const result = await probe("/big", 3_000);
    assert.equal(result.ok, true);
    assert.ok(result.responseMs < 1_000);
  });

  it("sends HEAD when asked, with the Webyz user agent and no cookie", async () => {
    seen.length = 0;
    await probe("/ok", 5_000, "HEAD");
    assert.equal(seen[0].method, "HEAD");
    assert.match(String(seen[0].headers["user-agent"]), /^WebyzUptime\//);
    assert.equal(seen[0].headers.cookie, undefined);
    assert.equal(seen[0].headers.authorization, undefined);
  });

  it("reports a refused connection", async () => {
    const result = await probeUrl("http://127.0.0.1:1/", { method: "GET", timeoutMs: 2_000 }, open);
    assert.equal(result.ok, false);
    assert.equal(result.error, "Connection refused");
  });
});

describe("probeUrl with the production rules", () => {
  it("refuses a literal loopback URL before connecting", async () => {
    seen.length = 0;
    const result = await probeUrl(`${base}/ok`, { method: "GET", timeoutMs: 2_000 });
    assert.equal(result.ok, false);
    assert.equal(result.error, "Address not allowed");
    assert.equal(seen.length, 0);
  });

  it("refuses a public-looking hostname that resolves to a private address", async () => {
    seen.length = 0;
    const port = new URL(base).port;
    const result = await probeUrl(
      `http://rebind.example.com:${port}/ok`,
      { method: "GET", timeoutMs: 2_000 },
      {
        // The port rule is lifted so the request would reach the test server
        // if the address rule let it; the address rule is the real one.
        checkTarget: (raw) => ({ ok: true, url: new URL(raw) }),
        isAllowedAddress: isPublicAddress,
        lookup: (_hostname, _options, callback) => callback(null, [{ address: "127.0.0.1", family: 4 }]),
      },
    );
    assert.equal(result.ok, false);
    assert.equal(result.error, "Address not allowed");
    assert.equal(seen.length, 0);
  });

  it("refuses a hostname when any of its addresses is private", async () => {
    const port = new URL(base).port;
    const result = await probeUrl(
      `http://mixed.example.com:${port}/ok`,
      { method: "GET", timeoutMs: 2_000 },
      {
        checkTarget: (raw) => ({ ok: true, url: new URL(raw) }),
        isAllowedAddress: isPublicAddress,
        lookup: (_hostname, _options, callback) =>
          callback(null, [
            { address: "93.184.216.34", family: 4 },
            { address: "10.0.0.5", family: 4 },
          ]),
      },
    );
    assert.equal(result.error, "Address not allowed");
  });

  it("keeps the port rule on redirects", () => {
    assert.equal(checkTarget("https://example.com:6379/").ok, false);
  });
});
