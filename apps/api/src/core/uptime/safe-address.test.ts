import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { checkTarget, isPublicAddress } from "./safe-address.js";

describe("isPublicAddress", () => {
  it("accepts globally routable addresses", () => {
    for (const a of ["1.1.1.1", "8.8.8.8", "93.184.216.34", "172.15.0.1", "172.32.0.1", "2606:4700:4700::1111"]) {
      assert.equal(isPublicAddress(a), true, a);
    }
  });

  it("rejects private, loopback, link-local and reserved IPv4", () => {
    for (const a of [
      "0.0.0.0",
      "10.0.0.1",
      "100.64.0.1",
      "127.0.0.1",
      "127.255.255.254",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "192.0.2.1",
      "198.18.0.1",
      "224.0.0.1",
      "255.255.255.255",
    ]) {
      assert.equal(isPublicAddress(a), false, a);
    }
  });

  it("rejects special IPv6 and IPv6 forms that reach a private IPv4 host", () => {
    for (const a of [
      "::",
      "::1",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "ff02::1",
      "2001:db8::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:10.0.0.1",
      "::ffff:169.254.169.254",
      "64:ff9b::a00:1",
      "2002:c0a8:101::1",
    ]) {
      assert.equal(isPublicAddress(a), false, a);
    }
  });

  it("accepts an IPv4-mapped public address", () => {
    assert.equal(isPublicAddress("::ffff:8.8.8.8"), true);
  });

  it("rejects anything that is not an IP literal", () => {
    for (const a of ["", "example.com", "1.2.3", "999.1.1.1"]) assert.equal(isPublicAddress(a), false, a);
  });
});

describe("checkTarget", () => {
  const reason = (raw: string) => {
    const r = checkTarget(raw);
    return r.ok ? null : r.reason;
  };

  it("accepts ordinary http and https URLs", () => {
    assert.equal(reason("https://example.com/health?x=1"), null);
    assert.equal(reason("http://example.com"), null);
    assert.equal(reason("https://example.com:443/"), null);
    assert.equal(reason("https://1.1.1.1/"), null);
  });

  it("rejects other schemes, credentials and ports", () => {
    assert.match(reason("ftp://example.com") ?? "", /http and https/);
    assert.match(reason("file:///etc/passwd") ?? "", /http and https/);
    assert.match(reason("https://user:pw@example.com") ?? "", /username or password/);
    assert.match(reason("http://example.com:6379/") ?? "", /ports 80 and 443/);
    assert.match(reason("https://example.com:8443/") ?? "", /ports 80 and 443/);
    assert.match(reason("not a url") ?? "", /full URL/);
  });

  it("rejects internal hosts however they are spelled", () => {
    for (const raw of [
      "http://localhost/",
      "http://api.localhost/",
      "http://postgres/",
      "http://127.0.0.1/",
      "http://127.1/",
      "http://2130706433/",
      "http://0x7f.0.0.1/",
      "http://[::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.5/",
      "http://192.168.0.1/",
    ]) {
      assert.notEqual(reason(raw), null, raw);
    }
  });
});
